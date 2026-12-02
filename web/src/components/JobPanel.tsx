import { useEffect, useState } from "react";
import type { Job } from "../types";

// Badge colours for each job status.
const STATUS_STYLES: Record<string, string> = {
  queued: "text-paper-200/90 border-ink-600",
  running: "text-rose border-rose/50",
  done: "text-teal border-teal/50",
  error: "text-danger border-danger/50",
};

/** Shows a job's status badge, progress bar, error and live log. */
export default function JobPanel({ job, onRetry, retrying }: { job: Job; onRetry: () => void; retrying: boolean }) {
  const [logOpen, setLogOpen] = useState(job.status !== "done");
  useEffect(() => {
    setLogOpen(job.status !== "done");
  }, [job.status]);
  const pct =
    job.total > 0 ? Math.min(100, Math.round((job.current / job.total) * 100)) : job.status === "done" ? 100 : 8;

  return (
    <div className="glass-card rounded-2xl border border-ink-700 bg-ink-900/70 p-4">
      <button
        type="button"
        onClick={() => setLogOpen((open) => !open)}
        aria-expanded={logOpen}
        aria-controls="pipeline-log"
        className="flex w-full flex-wrap items-center gap-x-3 gap-y-2 text-left"
      >
        <span
          className={[
            "rounded-full border px-2.5 py-0.5 font-mono text-[11px] uppercase tracking-wide",
            STATUS_STYLES[job.status] ?? STATUS_STYLES.queued,
          ].join(" ")}
        >
          {job.status}
        </span>
        <span className="font-mono text-xs text-paper-200/90">job {job.id}</span>
        <span className="font-mono text-xs text-paper-50">{job.message} ({job.files.length} file{job.files.length === 1 ? "" : "s"})</span>
        <span className="ml-auto font-mono text-xs text-paper-200/90">
          <span aria-hidden="true">{logOpen ? "▲" : "▼"}</span> {logOpen ? "Hide" : "View"} Pipeline Log
        </span>
      </button>

      {job.status !== "done" && (
        <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-ink-800">
          <div
            className={`h-full rounded-full transition-all duration-500 ${job.status === "error" ? "bg-danger" : "bg-red"}`}
            style={{ width: `${pct}%` }}
          />
        </div>
      )}

      {job.error && (
        <pre className="mt-4 overflow-x-auto rounded-lg border border-danger/30 bg-danger/5 p-3 font-mono text-xs text-danger">
          {job.error}
        </pre>
      )}
      {job.stage === "interrupted" && (
        <button type="button" onClick={onRetry} disabled={retrying} className="mt-4 rounded-lg bg-maroon px-4 py-2 font-mono text-xs font-semibold text-white disabled:opacity-50">
          {retrying ? "Retrying…" : "Retry interrupted run"}
        </button>
      )}

      <div id="pipeline-log" className={`collapsible-region ${logOpen ? "is-open" : ""}`} inert={!logOpen} aria-hidden={!logOpen}>
        <div>
          <div className="mt-4 max-h-56 overflow-y-auto rounded-lg border border-ink-800 bg-space-950 p-3 scrollbar-thin">
            {job.logs.length === 0 ? (
              <p className="font-mono text-xs text-paper-200/80">waiting for output…</p>
            ) : (
              job.logs.map((log, i) => (
                <div key={i} className="flex gap-3 font-mono text-xs leading-relaxed">
                  <span className="text-paper-200/90">{log.ts}</span>
                  <span className="text-paper-200/95">{log.message}</span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
