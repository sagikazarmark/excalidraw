import { exportToCanvas } from "@excalidraw/utils/export";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  DEFAULT_EXPORT_PADDING,
  EXPORT_SCALES,
  cloneJSON,
} from "@excalidraw/common";

import { getFrameLikeElements } from "@excalidraw/element";

import type {
  ExcalidrawFrameLikeElement,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";

import {
  batchExportFrames,
  downloadBlob,
  exportFrameToBlob,
} from "../data/batchExport";
import { t } from "../i18n";

import { downloadIcon } from "./icons";
import { Dialog } from "./Dialog";
import { RadioGroup } from "./RadioGroup";
import { Switch } from "./Switch";
import { FilledButton } from "./FilledButton";

import "./BatchExportDialog.scss";

import type { ActionManager } from "../actions/manager";
import type { BinaryFiles, UIAppState } from "../types";
import type { BatchExportFormat } from "../data/batchExport";

// ---------------------------------------------------------------------------
// Thumbnail component for a single frame
// ---------------------------------------------------------------------------

const FrameThumbnail = ({
  frame,
  allElements,
  appState,
  files,
  exportBackground,
  exportWithDarkMode,
}: {
  frame: ExcalidrawFrameLikeElement;
  allElements: readonly NonDeletedExcalidrawElement[];
  appState: Readonly<UIAppState>;
  files: BinaryFiles;
  exportBackground: boolean;
  exportWithDarkMode: boolean;
}) => {
  const canvasRef = useRef<HTMLDivElement>(null);
  const renderIdRef = useRef(0);

  useEffect(() => {
    const container = canvasRef.current;
    if (!container) {
      return;
    }

    const requestId = ++renderIdRef.current;

    exportToCanvas({
      elements: allElements,
      appState: {
        ...appState,
        exportBackground,
        exportWithDarkMode,
      },
      files,
      exportPadding: DEFAULT_EXPORT_PADDING,
      maxWidthOrHeight: 200,
      exportingFrame: frame,
    })
      .then((canvas) => {
        if (requestId !== renderIdRef.current) {
          return;
        }
        container.replaceChildren(canvas);
      })
      .catch(() => {
        if (requestId !== renderIdRef.current) {
        }
        // Silently fail - show empty preview
      });

    return () => {
      renderIdRef.current += 1;
    };
  }, [
    frame,
    allElements,
    appState,
    files,
    exportBackground,
    exportWithDarkMode,
  ]);

  return (
    <div ref={canvasRef} className="BatchExportModal__frameCard__preview">
      <span className="BatchExportModal__frameCard__preview__loading">...</span>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Main dialog content
// ---------------------------------------------------------------------------

type BatchExportModalProps = {
  appStateSnapshot: Readonly<UIAppState>;
  elementsSnapshot: readonly NonDeletedExcalidrawElement[];
  files: BinaryFiles;
  actionManager: ActionManager;
  name: string;
  exportWithDarkMode: boolean;
};

const BatchExportModal = ({
  appStateSnapshot,
  elementsSnapshot,
  files,
  name,
  exportWithDarkMode: initialExportDarkMode,
}: BatchExportModalProps) => {
  const frames = getFrameLikeElements(
    elementsSnapshot,
  ) as ExcalidrawFrameLikeElement[];

  // Pre-select frames that were selected before opening the dialog
  const initialSelected = new Set(
    frames
      .filter((f) => appStateSnapshot.selectedElementIds[f.id])
      .map((f) => f.id),
  );

  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    initialSelected.size > 0
      ? initialSelected
      : new Set(frames.map((f) => f.id)),
  );
  const [format, setFormat] = useState<BatchExportFormat>("png");
  const [exportScale, setExportScale] = useState(appStateSnapshot.exportScale);
  const [exportBackground, setExportBackground] = useState(
    appStateSnapshot.exportBackground,
  );
  const [exportDarkMode, setExportDarkMode] = useState(initialExportDarkMode);
  const [isExporting, setIsExporting] = useState(false);
  const [progress, setProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);

  const allSelected = selectedIds.size === frames.length;
  const noneSelected = selectedIds.size === 0;

  const toggleFrame = useCallback((frameId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(frameId)) {
        next.delete(frameId);
      } else {
        next.add(frameId);
      }
      return next;
    });
  }, []);

  const toggleAll = useCallback(() => {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(frames.map((f) => f.id)));
    }
  }, [allSelected, frames]);

  const handleExport = useCallback(async () => {
    const selectedFrames = frames.filter((f) => selectedIds.has(f.id));
    if (selectedFrames.length === 0) {
      return;
    }

    setIsExporting(true);
    setProgress({ current: 0, total: selectedFrames.length });

    try {
      const exportOpts = {
        format,
        exportScale,
        exportBackground,
        exportWithDarkMode: exportDarkMode,
        viewBackgroundColor: appStateSnapshot.viewBackgroundColor,
      };

      if (selectedFrames.length === 1) {
        // Single frame: direct download
        const frame = selectedFrames[0];
        const blob = await exportFrameToBlob(
          frame,
          elementsSnapshot,
          appStateSnapshot as any,
          files,
          exportOpts,
        );
        const extension = format === "svg" ? "svg" : "png";
        const frameName = frame.name || t("batchExportDialog.untitledFrame");
        downloadBlob(blob, `${frameName}.${extension}`);
      } else {
        // Multiple frames: ZIP download
        const zipBlob = await batchExportFrames(
          selectedFrames,
          elementsSnapshot,
          appStateSnapshot as any,
          files,
          exportOpts,
          (current, total) => setProgress({ current, total }),
        );
        downloadBlob(zipBlob, `${name || "excalidraw-frames"}.zip`);
      }
    } catch (error) {
      console.error("Batch export failed:", error);
    } finally {
      setIsExporting(false);
      setProgress(null);
    }
  }, [
    frames,
    selectedIds,
    format,
    exportScale,
    exportBackground,
    exportDarkMode,
    appStateSnapshot,
    elementsSnapshot,
    files,
    name,
  ]);

  if (frames.length === 0) {
    return (
      <div className="BatchExportModal">
        <div className="BatchExportModal__emptyState">
          <h3>{t("batchExportDialog.title")}</h3>
          <p>{t("batchExportDialog.noFrames")}</p>
        </div>
      </div>
    );
  }

  const selectedCount = selectedIds.size;

  return (
    <div className="BatchExportModal">
      <div className="BatchExportModal__header">
        <h3>{t("batchExportDialog.title")}</h3>
        <span style={{ fontSize: "0.875rem", opacity: 0.7 }}>
          {t("batchExportDialog.framesSelected").replace(
            "{{count}}",
            String(selectedCount),
          )}
        </span>
      </div>

      <div className="BatchExportModal__selectAll">
        <label>
          <input type="checkbox" checked={allSelected} onChange={toggleAll} />
          {allSelected
            ? t("batchExportDialog.deselectAll")
            : t("batchExportDialog.selectAll")}
        </label>
      </div>

      <div className="BatchExportModal__grid">
        {frames.map((frame) => {
          const isSelected = selectedIds.has(frame.id);
          return (
            <div
              key={frame.id}
              className={`BatchExportModal__frameCard${
                isSelected ? " BatchExportModal__frameCard--selected" : ""
              }`}
              onClick={() => toggleFrame(frame.id)}
            >
              <div style={{ position: "relative" }}>
                <input
                  type="checkbox"
                  className="BatchExportModal__frameCard__preview__checkbox"
                  checked={isSelected}
                  onChange={() => toggleFrame(frame.id)}
                  onClick={(e) => e.stopPropagation()}
                />
                <FrameThumbnail
                  frame={frame}
                  allElements={elementsSnapshot}
                  appState={appStateSnapshot}
                  files={files}
                  exportBackground={exportBackground}
                  exportWithDarkMode={exportDarkMode}
                />
              </div>
              <div
                className="BatchExportModal__frameCard__name"
                title={frame.name || t("batchExportDialog.untitledFrame")}
              >
                {frame.name || t("batchExportDialog.untitledFrame")}
              </div>
            </div>
          );
        })}
      </div>

      <div className="BatchExportModal__settings">
        <div className="BatchExportModal__settings__setting">
          <span className="BatchExportModal__settings__setting__label">
            {t("batchExportDialog.format")}
          </span>
          <RadioGroup
            name="batchExportFormat"
            value={format}
            onChange={(value) => setFormat(value as BatchExportFormat)}
            choices={[
              { value: "png", label: "PNG" },
              { value: "svg", label: "SVG" },
            ]}
          />
        </div>

        <div className="BatchExportModal__settings__setting">
          <span className="BatchExportModal__settings__setting__label">
            {t("batchExportDialog.label.scale")}
          </span>
          <RadioGroup
            name="batchExportScale"
            value={exportScale}
            onChange={(scale) => setExportScale(scale)}
            choices={EXPORT_SCALES.map((scale) => ({
              value: scale,
              label: `${scale}\u00d7`,
            }))}
          />
        </div>

        <div className="BatchExportModal__settings__setting">
          <span className="BatchExportModal__settings__setting__label">
            {t("batchExportDialog.label.withBackground")}
          </span>
          <Switch
            name="batchExportBackground"
            checked={exportBackground}
            onChange={setExportBackground}
          />
        </div>

        <div className="BatchExportModal__settings__setting">
          <span className="BatchExportModal__settings__setting__label">
            {t("batchExportDialog.label.darkMode")}
          </span>
          <Switch
            name="batchExportDarkMode"
            checked={exportDarkMode}
            onChange={setExportDarkMode}
          />
        </div>
      </div>

      <div className="BatchExportModal__footer">
        {progress && (
          <span className="BatchExportModal__footer__progress">
            {t("batchExportDialog.exporting")
              .replace("{{current}}", String(progress.current))
              .replace("{{total}}", String(progress.total))}
          </span>
        )}
        <FilledButton
          label={
            selectedCount > 1
              ? t("batchExportDialog.exportZip")
              : t("batchExportDialog.exportSingle")
          }
          icon={downloadIcon}
          onClick={handleExport}
          disabled={noneSelected || isExporting}
        >
          {selectedCount > 1
            ? t("batchExportDialog.exportZip")
            : t("batchExportDialog.exportSingle")}
        </FilledButton>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Wrapper with Dialog + snapshot
// ---------------------------------------------------------------------------

export const BatchExportDialog = ({
  elements,
  appState,
  files,
  actionManager,
  onCloseRequest,
  name,
}: {
  appState: UIAppState;
  elements: readonly NonDeletedExcalidrawElement[];
  files: BinaryFiles;
  actionManager: ActionManager;
  onCloseRequest: () => void;
  name: string;
}) => {
  const [{ appStateSnapshot, elementsSnapshot }] = useState(() => ({
    appStateSnapshot: cloneJSON(appState),
    elementsSnapshot: cloneJSON(elements),
  }));

  return (
    <Dialog onCloseRequest={onCloseRequest} size="wide" title={false}>
      <BatchExportModal
        elementsSnapshot={elementsSnapshot}
        appStateSnapshot={appStateSnapshot}
        files={files}
        actionManager={actionManager}
        name={name}
        exportWithDarkMode={appState.exportWithDarkMode}
      />
    </Dialog>
  );
};
