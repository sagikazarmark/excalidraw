import { inflateRaw } from "pako";

import type { ExcalidrawFrameElement } from "@excalidraw/element/types";

import { getDefaultAppState } from "../appState";
import {
  batchExportFrames,
  deduplicateNames,
  downloadBlob,
  exportFrameToBlob,
  sanitizeFilename,
} from "../data/batchExport";

import type { AppState } from "../types";

import { API } from "./helpers/api";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** getDefaultAppState omits a few fields; fill them in for tests */
const testAppState = (): AppState =>
  ({
    ...getDefaultAppState(),
    width: 1000,
    height: 1000,
    offsetTop: 0,
    offsetLeft: 0,
  }) as AppState;

/** API.createElement doesn't accept `name` for frames, so mutate after */
const createFrame = (opts: {
  name?: string;
  width?: number;
  height?: number;
  x?: number;
  y?: number;
}) => {
  const frame = API.createElement({
    type: "frame",
    width: opts.width,
    height: opts.height,
    x: opts.x,
    y: opts.y,
  });
  if (opts.name !== undefined) {
    (frame as any).name = opts.name;
  }
  return frame as ExcalidrawFrameElement;
};

// ---------------------------------------------------------------------------
// ZIP parsing — just enough to verify structure from buildZip
// ---------------------------------------------------------------------------

type ZipEntry = {
  filename: string;
  compressedSize: number;
  uncompressedSize: number;
  data: Uint8Array;
};

const parseZip = (buffer: ArrayBuffer): ZipEntry[] => {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const entries: ZipEntry[] = [];
  let offset = 0;

  while (offset < bytes.length) {
    const sig = view.getUint32(offset, true);
    if (sig !== 0x04034b50) {
      break;
    }
    const compressedSize = view.getUint32(offset + 18, true);
    const uncompressedSize = view.getUint32(offset + 22, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const filename = new TextDecoder().decode(
      bytes.slice(offset + 30, offset + 30 + nameLen),
    );
    const dataStart = offset + 30 + nameLen + extraLen;
    const compressed = bytes.slice(dataStart, dataStart + compressedSize);
    const data = inflateRaw(compressed);

    entries.push({ filename, compressedSize, uncompressedSize, data });
    offset = dataStart + compressedSize;
  }

  return entries;
};

/** jsdom Blob doesn't have .arrayBuffer(); polyfill via FileReader */
const blobToArrayBuffer = (blob: Blob): Promise<ArrayBuffer> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = reject;
    reader.readAsArrayBuffer(blob);
  });

const blobToText = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsText(blob);
  });

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("sanitizeFilename", () => {
  it("replaces invalid characters with underscore", () => {
    expect(sanitizeFilename('my<file>name:with"bad|chars')).toBe(
      "my_file_name_with_bad_chars",
    );
  });

  it("returns 'untitled' for empty string", () => {
    expect(sanitizeFilename("")).toBe("untitled");
  });

  it("preserves valid characters", () => {
    expect(sanitizeFilename("My Diagram - v2 (final)")).toBe(
      "My Diagram - v2 (final)",
    );
  });
});

describe("deduplicateNames", () => {
  it("returns names unchanged when all unique", () => {
    expect(deduplicateNames(["a.png", "b.png", "c.png"])).toEqual([
      "a.png",
      "b.png",
      "c.png",
    ]);
  });

  it("appends numbers before extension for duplicates", () => {
    expect(deduplicateNames(["Frame.png", "Frame.png", "Frame.png"])).toEqual([
      "Frame (1).png",
      "Frame (2).png",
      "Frame (3).png",
    ]);
  });

  it("handles mixed unique and duplicate names", () => {
    expect(
      deduplicateNames(["Diagram.svg", "Frame.svg", "Diagram.svg"]),
    ).toEqual(["Diagram (1).svg", "Frame.svg", "Diagram (2).svg"]);
  });

  it("handles names without extension", () => {
    expect(deduplicateNames(["Frame", "Frame"])).toEqual([
      "Frame (1)",
      "Frame (2)",
    ]);
  });
});

describe("exportFrameToBlob", () => {
  it("exports a single frame as PNG blob", async () => {
    const frame = createFrame({
      name: "MyFrame",
      width: 100,
      height: 100,
      x: 0,
      y: 0,
    });
    const rect = API.createElement({
      type: "rectangle",
      width: 50,
      height: 50,
      x: 10,
      y: 10,
      frameId: frame.id,
    });

    const blob = await exportFrameToBlob(
      frame,
      [frame, rect],
      testAppState(),
      {},
      {
        format: "png",
        exportScale: 1,
        exportBackground: true,
        exportWithDarkMode: false,
        viewBackgroundColor: "#ffffff",
      },
    );

    expect(blob).toBeInstanceOf(Blob);
    expect(blob.size).toBeGreaterThan(0);
  });

  it("exports a single frame as SVG blob", async () => {
    const frame = createFrame({
      name: "MyFrame",
      width: 100,
      height: 100,
      x: 0,
      y: 0,
    });

    const blob = await exportFrameToBlob(
      frame,
      [frame],
      testAppState(),
      {},
      {
        format: "svg",
        exportScale: 1,
        exportBackground: true,
        exportWithDarkMode: false,
        viewBackgroundColor: "#ffffff",
      },
    );

    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe("image/svg+xml");
    const text = await blobToText(blob);
    expect(text).toContain("<svg");
  });
});

describe("batchExportFrames", () => {
  it("produces a valid ZIP with correct filenames", async () => {
    const frame1 = createFrame({
      name: "Architecture",
      width: 200,
      height: 200,
      x: 0,
      y: 0,
    });
    const frame2 = createFrame({
      name: "Flowchart",
      width: 200,
      height: 200,
      x: 300,
      y: 0,
    });
    const rect1 = API.createElement({
      type: "rectangle",
      width: 50,
      height: 50,
      x: 10,
      y: 10,
      frameId: frame1.id,
    });
    const rect2 = API.createElement({
      type: "rectangle",
      width: 50,
      height: 50,
      x: 310,
      y: 10,
      frameId: frame2.id,
    });

    const zipBlob = await batchExportFrames(
      [frame1, frame2],
      [frame1, rect1, frame2, rect2],
      testAppState(),
      {},
      {
        format: "png",
        exportScale: 1,
        exportBackground: false,
        exportWithDarkMode: false,
        viewBackgroundColor: "#ffffff",
      },
    );

    expect(zipBlob.type).toBe("application/zip");

    const buffer = await blobToArrayBuffer(zipBlob);
    const entries = parseZip(buffer);

    expect(entries).toHaveLength(2);
    expect(entries[0].filename).toBe("Architecture.png");
    expect(entries[1].filename).toBe("Flowchart.png");
    expect(entries[0].data.length).toBeGreaterThan(0);
    expect(entries[1].data.length).toBeGreaterThan(0);
  });

  it("deduplicates unnamed frames in ZIP", async () => {
    const frame1 = createFrame({ width: 100, height: 100, x: 0, y: 0 });
    const frame2 = createFrame({ width: 100, height: 100, x: 200, y: 0 });

    const zipBlob = await batchExportFrames(
      [frame1, frame2],
      [frame1, frame2],
      testAppState(),
      {},
      {
        format: "svg",
        exportScale: 1,
        exportBackground: false,
        exportWithDarkMode: false,
        viewBackgroundColor: "#ffffff",
      },
    );

    const entries = parseZip(await blobToArrayBuffer(zipBlob));
    expect(entries[0].filename).toBe("Frame (1).svg");
    expect(entries[1].filename).toBe("Frame (2).svg");
  });

  it("calls onProgress callback", async () => {
    const frame1 = createFrame({
      name: "A",
      width: 100,
      height: 100,
      x: 0,
      y: 0,
    });
    const frame2 = createFrame({
      name: "B",
      width: 100,
      height: 100,
      x: 200,
      y: 0,
    });

    const progressCalls: [number, number][] = [];

    await batchExportFrames(
      [frame1, frame2],
      [frame1, frame2],
      testAppState(),
      {},
      {
        format: "png",
        exportScale: 1,
        exportBackground: false,
        exportWithDarkMode: false,
        viewBackgroundColor: "#ffffff",
      },
      (current, total) => progressCalls.push([current, total]),
    );

    expect(progressCalls).toEqual([
      [1, 2],
      [2, 2],
    ]);
  });
});

describe("downloadBlob", () => {
  it("creates and clicks a download link", () => {
    const revokeURL = vi.spyOn(URL, "revokeObjectURL");
    const createURL = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:test");
    const clickSpy = vi.fn();
    const appendSpy = vi.spyOn(document.body, "appendChild");
    const removeSpy = vi.spyOn(document.body, "removeChild");

    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
      const el = origCreate(tag);
      if (tag === "a") {
        el.click = clickSpy;
      }
      return el;
    });

    const blob = new Blob(["test"], { type: "text/plain" });
    downloadBlob(blob, "test.txt");

    expect(createURL).toHaveBeenCalledWith(blob);
    expect(appendSpy).toHaveBeenCalled();
    expect(clickSpy).toHaveBeenCalled();
    expect(removeSpy).toHaveBeenCalled();
    expect(revokeURL).toHaveBeenCalledWith("blob:test");

    vi.restoreAllMocks();
  });
});
