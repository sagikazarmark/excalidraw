import { deflateRaw } from "pako";

import {
  DEFAULT_EXPORT_PADDING,
  MIME_TYPES,
  SVG_DOCUMENT_PREAMBLE,
} from "@excalidraw/common";

import { getElementsOverlappingFrame } from "@excalidraw/element";

import type {
  ExcalidrawFrameLikeElement,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";

import { exportToCanvas, exportToSvg } from "../scene/export";

import { canvasToBlob } from "./blob";

import type { AppState, BinaryFiles } from "../types";

// ---------------------------------------------------------------------------
// Minimal ZIP builder using pako (already a dependency)
// ---------------------------------------------------------------------------

const crc32Table = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c;
  }
  return table;
})();

const crc32 = (data: Uint8Array): number => {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = crc32Table[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

const textEncoder = new TextEncoder();

const buildZip = (files: { name: string; data: Uint8Array }[]): Uint8Array => {
  const entries: {
    name: Uint8Array;
    compressed: Uint8Array;
    crc: number;
    uncompressedSize: number;
    offset: number;
  }[] = [];

  // Calculate total size for pre-allocation
  let localHeadersSize = 0;
  const preparedFiles = files.map((file) => {
    const nameBytes = textEncoder.encode(file.name);
    const compressed = deflateRaw(file.data);
    const crc = crc32(file.data);
    // Local file header: 30 bytes fixed + name length + compressed data
    localHeadersSize += 30 + nameBytes.length + compressed.length;
    return { nameBytes, compressed, crc, uncompressedSize: file.data.length };
  });

  // Central directory: 46 bytes fixed + name length per entry
  const centralDirSize = preparedFiles.reduce(
    (sum, f) => sum + 46 + f.nameBytes.length,
    0,
  );
  // End of central directory: 22 bytes
  const totalSize = localHeadersSize + centralDirSize + 22;

  const buffer = new Uint8Array(totalSize);
  const view = new DataView(buffer.buffer);
  let offset = 0;

  // Write local file headers + data
  for (const file of preparedFiles) {
    const localOffset = offset;
    entries.push({
      name: file.nameBytes,
      compressed: file.compressed,
      crc: file.crc,
      uncompressedSize: file.uncompressedSize,
      offset: localOffset,
    });

    // Local file header signature
    view.setUint32(offset, 0x04034b50, true);
    offset += 4;
    // Version needed to extract (2.0)
    view.setUint16(offset, 20, true);
    offset += 2;
    // General purpose bit flag
    view.setUint16(offset, 0, true);
    offset += 2;
    // Compression method (8 = deflate)
    view.setUint16(offset, 8, true);
    offset += 2;
    // Last mod file time/date (zero)
    view.setUint32(offset, 0, true);
    offset += 4;
    // CRC-32
    view.setUint32(offset, file.crc, true);
    offset += 4;
    // Compressed size
    view.setUint32(offset, file.compressed.length, true);
    offset += 4;
    // Uncompressed size
    view.setUint32(offset, file.uncompressedSize, true);
    offset += 4;
    // File name length
    view.setUint16(offset, file.nameBytes.length, true);
    offset += 2;
    // Extra field length
    view.setUint16(offset, 0, true);
    offset += 2;
    // File name
    buffer.set(file.nameBytes, offset);
    offset += file.nameBytes.length;
    // Compressed data
    buffer.set(file.compressed, offset);
    offset += file.compressed.length;
  }

  // Write central directory
  const centralDirOffset = offset;
  for (const entry of entries) {
    // Central directory file header signature
    view.setUint32(offset, 0x02014b50, true);
    offset += 4;
    // Version made by
    view.setUint16(offset, 20, true);
    offset += 2;
    // Version needed to extract
    view.setUint16(offset, 20, true);
    offset += 2;
    // General purpose bit flag
    view.setUint16(offset, 0, true);
    offset += 2;
    // Compression method
    view.setUint16(offset, 8, true);
    offset += 2;
    // Last mod file time/date
    view.setUint32(offset, 0, true);
    offset += 4;
    // CRC-32
    view.setUint32(offset, entry.crc, true);
    offset += 4;
    // Compressed size
    view.setUint32(offset, entry.compressed.length, true);
    offset += 4;
    // Uncompressed size
    view.setUint32(offset, entry.uncompressedSize, true);
    offset += 4;
    // File name length
    view.setUint16(offset, entry.name.length, true);
    offset += 2;
    // Extra field length
    view.setUint16(offset, 0, true);
    offset += 2;
    // File comment length
    view.setUint16(offset, 0, true);
    offset += 2;
    // Disk number start
    view.setUint16(offset, 0, true);
    offset += 2;
    // Internal file attributes
    view.setUint16(offset, 0, true);
    offset += 2;
    // External file attributes
    view.setUint32(offset, 0, true);
    offset += 4;
    // Relative offset of local header
    view.setUint32(offset, entry.offset, true);
    offset += 4;
    // File name
    buffer.set(entry.name, offset);
    offset += entry.name.length;
  }

  // End of central directory record
  const eocdOffset = offset;
  view.setUint32(offset, 0x06054b50, true);
  offset += 4;
  // Disk number
  view.setUint16(offset, 0, true);
  offset += 2;
  // Disk number with central directory
  view.setUint16(offset, 0, true);
  offset += 2;
  // Number of entries on this disk
  view.setUint16(offset, entries.length, true);
  offset += 2;
  // Total number of entries
  view.setUint16(offset, entries.length, true);
  offset += 2;
  // Central directory size
  view.setUint32(offset, eocdOffset - centralDirOffset, true);
  offset += 4;
  // Central directory offset
  view.setUint32(offset, centralDirOffset, true);
  offset += 4;
  // Comment length
  view.setUint16(offset, 0, true);
  offset += 2;

  return buffer;
};

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

const INVALID_FILENAME_CHARS = /[<>:"/\\|?*]/g;

export const sanitizeFilename = (name: string): string => {
  return name.replace(INVALID_FILENAME_CHARS, "_").trim() || "untitled";
};

export const deduplicateNames = (names: string[]): string[] => {
  const counts = new Map<string, number>();
  return names.map((name) => {
    const dotIdx = name.lastIndexOf(".");
    const base = dotIdx > 0 ? name.slice(0, dotIdx) : name;
    const ext = dotIdx > 0 ? name.slice(dotIdx) : "";

    const count = counts.get(name) || 0;
    counts.set(name, count + 1);
    if (count === 0) {
      const totalOccurrences = names.filter((n) => n === name).length;
      if (totalOccurrences > 1) {
        return `${base} (1)${ext}`;
      }
      return name;
    }
    return `${base} (${count + 1})${ext}`;
  });
};

export type BatchExportFormat = "png" | "svg";

export type BatchExportResult = {
  blob: Blob;
  filename: string;
};

export const exportFrameToBlob = async (
  frame: ExcalidrawFrameLikeElement,
  allElements: readonly NonDeletedExcalidrawElement[],
  appState: AppState,
  files: BinaryFiles,
  opts: {
    format: BatchExportFormat;
    exportScale: number;
    exportBackground: boolean;
    exportWithDarkMode: boolean;
    viewBackgroundColor: string;
  },
): Promise<Blob> => {
  const frameElements = getElementsOverlappingFrame(
    allElements,
    frame,
  ) as NonDeletedExcalidrawElement[];

  if (opts.format === "svg") {
    const svg = await exportToSvg(
      frameElements,
      {
        exportBackground: opts.exportBackground,
        exportWithDarkMode: opts.exportWithDarkMode,
        viewBackgroundColor: opts.viewBackgroundColor,
        exportPadding: DEFAULT_EXPORT_PADDING,
        exportScale: opts.exportScale,
        exportEmbedScene: false,
      },
      files,
      { exportingFrame: frame },
    );
    return new Blob([SVG_DOCUMENT_PREAMBLE + svg.outerHTML], {
      type: MIME_TYPES.svg,
    });
  }

  // PNG
  const canvas = exportToCanvas(
    frameElements,
    {
      ...appState,
      exportScale: opts.exportScale,
      exportBackground: opts.exportBackground,
      exportWithDarkMode: opts.exportWithDarkMode,
    },
    files,
    {
      exportBackground: opts.exportBackground,
      viewBackgroundColor: opts.viewBackgroundColor,
      exportPadding: DEFAULT_EXPORT_PADDING,
      exportingFrame: frame,
    },
  );

  return canvasToBlob(canvas);
};

export const batchExportFrames = async (
  frames: ExcalidrawFrameLikeElement[],
  allElements: readonly NonDeletedExcalidrawElement[],
  appState: AppState,
  files: BinaryFiles,
  opts: {
    format: BatchExportFormat;
    exportScale: number;
    exportBackground: boolean;
    exportWithDarkMode: boolean;
    viewBackgroundColor: string;
  },
  onProgress?: (completed: number, total: number) => void,
): Promise<Blob> => {
  const extension = opts.format === "svg" ? "svg" : "png";

  const rawNames = frames.map(
    (frame) => `${sanitizeFilename(frame.name || "Frame")}.${extension}`,
  );
  const filenames = deduplicateNames(rawNames);

  const zipFiles: { name: string; data: Uint8Array }[] = [];

  for (let i = 0; i < frames.length; i++) {
    const blob = await exportFrameToBlob(
      frames[i],
      allElements,
      appState,
      files,
      opts,
    );
    const arrayBuffer = await new Response(blob).arrayBuffer();
    zipFiles.push({
      name: filenames[i],
      data: new Uint8Array(arrayBuffer),
    });
    onProgress?.(i + 1, frames.length);
  }

  const zipData = buildZip(zipFiles);
  return new Blob([zipData.buffer as ArrayBuffer], {
    type: "application/zip",
  });
};

export const downloadBlob = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
};
