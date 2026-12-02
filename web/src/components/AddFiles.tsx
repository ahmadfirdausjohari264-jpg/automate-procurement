import { useState } from "react";
import { addJobFiles } from "../api";
import { isSupportedItbFile, ITB_FILE_ACCEPT } from "../itbFiles";
import type { Job } from "../types";

interface Props {
  jobId: string;
  /** Called once the backend has queued the incremental reprocess. */
  onProcessed: (job: Job, count: number) => void;
  onError: (message: string) => void;
  addedCount: number;
  disabled: boolean;
}

/**
 * Lets the user add documents/screenshots to a finished ITB run. The backend
 * reprocesses only the new files — existing line items are kept as-is.
 */
export default function AddFiles({ jobId, onProcessed, onError, addedCount, disabled }: Props) {
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  /** Filter a file list down to the accepted extensions. */
  const pick = (list: FileList | null) => {
    if (!list) return;
    setFiles(Array.from(list).filter((f) => isSupportedItbFile(f.name)));
  };

  /** Upload the selected files and start the incremental reprocess. */
  const add = async () => {
    if (!files.length || busy) return;
    setBusy(true);
    try {
      const job = await addJobFiles(jobId, files);
      setFiles([]);
      setOpen(false);
      onProcessed(job, files.length);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          disabled={disabled || busy}
          aria-expanded={open}
          aria-controls="add-files-panel"
          className="rounded-lg border border-ink-700 bg-ink-900/70 px-3 py-2 font-mono text-xs text-paper-50 transition hover:border-rose/50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          + Add Files to ITB
        </button>
        {addedCount > 0 && (
          <span role="status" className="rounded-full border border-teal/30 bg-teal/5 px-2.5 py-1 font-mono text-[11px] text-teal">
            + {addedCount} file{addedCount === 1 ? "" : "s"} added
          </span>
        )}
      </div>
      <div id="add-files-panel" className={`collapsible-region ${open ? "is-open" : ""}`} inert={!open} aria-hidden={!open}>
        <div>
          <div className="mt-3 rounded-xl border border-ink-700 bg-ink-900/70 p-4">
            <p className="font-sans text-xs leading-relaxed text-paper-200/85">
              Only new or changed files are reprocessed; existing line items and requirements are kept.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  const input = document.createElement("input");
                  input.type = "file";
                  input.multiple = true;
                  input.accept = ITB_FILE_ACCEPT;
                  input.onchange = () => pick(input.files);
                  input.click();
                }}
                disabled={busy || disabled}
                className="rounded-lg border border-ink-700 bg-ink-800 px-3 py-2 font-mono text-xs text-paper-200/95 transition hover:border-rose/50 hover:text-rose disabled:cursor-not-allowed disabled:opacity-50"
              >
                + choose files
              </button>

              {files.map((f) => (
                <span
                  key={f.name}
                  className="flex items-center gap-2 rounded-lg border border-ink-700 bg-ink-800 px-3 py-1.5 font-mono text-xs text-paper-200/95"
                >
                  <span className="max-w-[200px] truncate">{f.name}</span>
                  <span className="text-paper-200/80">{formatBytes(f.size)}</span>
                </span>
              ))}
            </div>

            <button
              type="button"
              onClick={add}
              disabled={busy || disabled || !files.length}
              className="mt-3 rounded-lg bg-maroon px-4 py-2 font-mono text-xs font-semibold text-paper-50 transition hover:bg-maroon-light disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? "PROCESSING…" : "Add & reprocess"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Format a byte count as a short human-readable string (B / KB / MB). */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}