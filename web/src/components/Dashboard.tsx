import { useEffect, useMemo, useRef, useState } from "react";
import { listSuppliers } from "../api";
import { isSupportedItbFile, ITB_FILE_ACCEPT } from "../itbFiles";
import type { HistoryItem, Job, SavedSupplier } from "../types";

function AnimatedCount({ value, visible }: { value: number; visible: boolean }) {
  const [displayed, setDisplayed] = useState(value);
  useEffect(() => {
    if (!visible || value === 0 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setDisplayed(value);
      return;
    }
    let frame = 0;
    let start: number | null = null;
    const tick = (now: number) => {
      if (start === null) start = now;
      const progress = Math.min(1, (now - start) / 650);
      setDisplayed(Math.round(value * (1 - (1 - progress) ** 3)));
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, visible]);
  return <span aria-label={String(value)}>{displayed}</span>;
}

function relativeTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const minutes = Math.max(0, Math.floor((Date.now() - date.getTime()) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return days < 7 ? `${days}d ago` : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function ActivityChart({ history }: { history: HistoryItem[] }) {
  const [activeDay, setActiveDay] = useState<number | null>(null);
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(today);
    date.setUTCDate(today.getUTCDate() - (6 - index));
    return date;
  });
  const counts = days.map((day) => {
    const key = day.toISOString().slice(0, 10);
    return history.filter((item) => item.created_at.slice(0, 10) === key).length;
  });
  const peak = Math.max(...counts, 1);
  const points = counts.map((count, index) => ({ x: 8 + (index * 284) / 6, y: 52 - (count / peak) * 42 }));
  const hasActivity = counts.some((count) => count > 0);
  const line = hasActivity
    ? points.slice(1).reduce((path, point, index) => {
      const previous = points[index];
      const middle = (previous.x + point.x) / 2;
      return `${path} C ${middle},${previous.y} ${middle},${point.y} ${point.x},${point.y}`;
    }, `M ${points[0].x},${points[0].y}`)
    : "";
  const area = hasActivity ? `${line} L 292,58 L 8,58 Z` : "";

  return (
    <div className="relative" role="group" aria-label="JobList runs per day over the last seven days">
      <svg viewBox="0 0 300 76" className="h-[72px] w-full" aria-label="Seven-day activity chart">
        <defs>
          <linearGradient id="activity-fill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#f43f5e" stopOpacity=".24" />
            <stop offset="100%" stopColor="#f43f5e" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="activity-line" x1="0" x2="1" y1="0" y2="0">
            <stop offset="0%" stopColor="#e11d48" /><stop offset="100%" stopColor="#fb7185" />
          </linearGradient>
        </defs>
        <path d="M 8,58 H 292" stroke="var(--color-ink-700)" strokeWidth="1" />
        {line && <path d={area} fill="url(#activity-fill)" />}
        {line && <path d={line} fill="none" stroke="url(#activity-line)" strokeWidth="2" vectorEffect="non-scaling-stroke" className="activity-glow" />}
        {hasActivity ? points.map((point, index) => {
          const label = `${days[index].toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" })}: ${counts[index]} ${counts[index] === 1 ? "run" : "runs"}`;
          return (
            <g key={days[index].toISOString()}>
              <circle cx={point.x} cy={point.y} r={activeDay === index ? 4 : 2.5} fill="#f43f5e" stroke="var(--color-ink-950)" strokeWidth="1.5" className="activity-glow transition-all duration-200" />
              <circle cx={point.x} cy={point.y} r="9" fill="transparent" tabIndex={0} role="img" aria-label={label}
                onMouseEnter={() => setActiveDay(index)} onMouseLeave={() => setActiveDay(null)}
                onFocus={() => setActiveDay(index)} onBlur={() => setActiveDay(null)} />
              <text x={point.x} y="72" textAnchor="middle" fill="var(--color-paper-200)" fontSize="6" fontFamily="monospace">
                {days[index].toLocaleDateString(undefined, { weekday: "narrow", timeZone: "UTC" })}
              </text>
            </g>
          );
        }) : (
          <text x="150" y="34" textAnchor="middle" fill="var(--color-paper-200)" fontSize="8" fontFamily="monospace">
            No recent JobList activity
          </text>
        )}
      </svg>
      {hasActivity && activeDay !== null && (
        <div role="tooltip" className="pointer-events-none absolute left-1/2 top-0 -translate-x-1/2 rounded-md border border-ink-700 bg-ink-900 px-2 py-1 font-mono text-[10px] text-paper-50 shadow-sm">
          {days[activeDay].toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" })}: {counts[activeDay]} {counts[activeDay] === 1 ? "run" : "runs"}
        </div>
      )}
    </div>
  );
}

function formatDuration(milliseconds: number): string {
  const minutes = Math.floor(milliseconds / 60_000);
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

interface AttendanceState {
  date: string;
  clockInAt: number | null;
  elapsedMs: number;
}

function localDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatClockTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });
}

function readAttendance(storageKey: string): AttendanceState {
  const today = localDateKey(new Date());
  try {
    const stored = localStorage.getItem(storageKey);
    if (stored) {
      const state = JSON.parse(stored) as AttendanceState;
      if (
        state.date === today &&
        (state.clockInAt === null || Number.isFinite(state.clockInAt)) &&
        Number.isFinite(state.elapsedMs) &&
        state.elapsedMs >= 0
      ) {
        return state;
      }
    }
  } catch {
    // Ignore stale or malformed local attendance state and start a fresh day.
  }
  return { date: today, clockInAt: null, elapsedMs: 0 };
}

function AttendanceBanner({ storageKey, visible }: { storageKey: string; visible: boolean }) {
  const [attendance, setAttendance] = useState(() => readAttendance(storageKey));
  const [now, setNow] = useState(() => Date.now());
  const clockInAt = attendance.clockInAt;
  const active = clockInAt !== null;
  const totalMs = attendance.elapsedMs + (active ? Math.max(0, now - clockInAt) : 0);
  const time = new Date(now).toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });

  useEffect(() => {
    if (!visible) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [visible]);

  useEffect(() => {
    localStorage.setItem(storageKey, JSON.stringify(attendance));
  }, [attendance, storageKey]);

  const clockIn = () => {
    const startedAt = Date.now();
    setNow(startedAt);
    setAttendance((current) => ({
      date: localDateKey(new Date(startedAt)),
      clockInAt: startedAt,
      elapsedMs: current.date === localDateKey(new Date(startedAt)) ? current.elapsedMs : 0,
    }));
  };
  const clockOut = () => {
    if (clockInAt === null) return;
    const endedAt = Date.now();
    setNow(endedAt);
    setAttendance((current) => ({
      ...current,
      clockInAt: null,
      elapsedMs: current.elapsedMs + Math.max(0, endedAt - clockInAt),
    }));
  };

  return (
    <section
      aria-label="Time tracking and attendance"
      className="functional-card functional-red workspace-card relative mb-5 overflow-hidden rounded-2xl border border-ink-700 bg-ink-900/90 p-4 shadow-2xl shadow-black/20 sm:p-5"
    >
      <div className="grid gap-5 lg:grid-cols-[minmax(230px,1fr)_minmax(0,1.4fr)_auto] lg:items-center">
        <div className="border-b border-ink-700 pb-4 lg:border-b-0 lg:border-r lg:pb-0 lg:pr-6">
          <p className="attendance-badge functional-accent theme-tag mb-2 inline-flex rounded-md border border-red/30 bg-red/10 px-2 py-1 font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-red">
            Time Tracking &amp; Attendance
          </p>
          <p className="attendance-clock font-mono text-3xl tracking-[0.08em] text-paper-50 sm:text-[2rem]" aria-label={`Current time ${time}`}>
            <span aria-hidden="true">{Array.from(time).map((character, index) => (
              <span className="clock-digit" key={`${index}-${character}`}>{character === " " ? "\u00a0" : character}</span>
            ))}</span>
          </p>
          <p className={`mt-1 flex items-center gap-2 font-mono text-[10px] tracking-wide ${active ? "text-teal" : "text-paper-200/50"}`}>
            <span aria-hidden="true" className={`animate-pulse-dot h-1.5 w-1.5 rounded-full ${active ? "bg-teal" : "bg-paper-200/60"}`} />
            {active ? `CLOCKED IN AT: ${formatClockTime(clockInAt)}` : "NOT CLOCKED IN"}
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="border-b border-ink-700 pb-3 sm:border-b-0 sm:border-r sm:pb-0 sm:pr-4">
            <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-paper-200">Total Hours Today</p>
            <p className="mt-2 font-mono text-xl text-paper-50">{formatDuration(totalMs)}</p>
          </div>
          <div>
            <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-paper-200">Shift Status</p>
            <p className={`mt-2 inline-flex items-center gap-2 font-mono text-sm ${active ? "text-teal" : "text-paper-200/60"}`}>
              <span className={`h-2 w-2 rounded-full ${active ? "animate-pulse-dot bg-teal shadow-[0_0_10px_rgba(16,185,129,0.65)]" : "bg-paper-200/35"}`} />
              {active ? "ACTIVE (In Progress)" : "NOT CLOCKED IN"}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-2 lg:justify-end">
          <button
            onClick={clockIn}
            disabled={active}
            className="clock-action inline-flex items-center gap-2 rounded-lg px-4 py-2.5 font-sans text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-50"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <path d="m8 12 2.5 2.5L16 9" />
            </svg>
            Clock In
          </button>
          <button
            onClick={clockOut}
            disabled={!active}
            className="clock-secondary inline-flex items-center gap-2 rounded-lg border px-4 py-2.5 font-sans text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-45"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <path d="M8 12h8" />
            </svg>
            Clock Out
          </button>
        </div>
      </div>
    </section>
  );
}

export default function Dashboard({
  history,
  job,
  running,
  attendanceKey,
  visible,
  onFiles,
  onNewRun,
  onOpenDirectory,
  onError,
}: {
  history: HistoryItem[];
  job: Job | null;
  running: boolean;
  attendanceKey: string;
  visible: boolean;
  onFiles: (files: File[]) => void;
  onNewRun: () => void;
  onOpenDirectory: (query?: string) => void;
  onError: (message: string) => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const directorySearchRef = useRef<HTMLInputElement>(null);
  const highlightFrame = useRef(0);
  const highlightBounds = useRef<DOMRect | null>(null);
  const [dragging, setDragging] = useState(false);
  const [directoryLoading, setDirectoryLoading] = useState(true);
  const [contractors, setContractors] = useState<SavedSupplier[]>([]);
  const [directoryQuery, setDirectoryQuery] = useState("");

  useEffect(() => () => cancelAnimationFrame(highlightFrame.current), []);
  const cardHighlight = {
    onPointerEnter: (event: React.PointerEvent<HTMLElement>) => {
      if (event.pointerType === "mouse") highlightBounds.current = event.currentTarget.getBoundingClientRect();
    },
    onPointerMove: (event: React.PointerEvent<HTMLElement>) => {
      const bounds = highlightBounds.current;
      if (event.pointerType !== "mouse" || !bounds) return;
      const card = event.currentTarget;
      const x = event.clientX - bounds.left;
      const y = event.clientY - bounds.top;
      cancelAnimationFrame(highlightFrame.current);
      highlightFrame.current = requestAnimationFrame(() => {
        card.style.setProperty("--mouse-x", `${x}px`);
        card.style.setProperty("--mouse-y", `${y}px`);
      });
    },
    onPointerLeave: () => {
      highlightBounds.current = null;
      cancelAnimationFrame(highlightFrame.current);
    },
  };
  useEffect(() => {
    setDirectoryQuery("");
    if (directorySearchRef.current) directorySearchRef.current.value = "";
  }, []);

  useEffect(() => {
    let cancelled = false;
    listSuppliers()
      .then((rows) => {
        if (!cancelled) {
          setContractors(rows);
        }
      })
      .catch((error) => {
        if (!cancelled) onError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (!cancelled) setDirectoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [onError]);

  const matches = useMemo(() => {
    const query = directoryQuery.trim().toLowerCase();
    return contractors
      .filter((supplier) =>
        !query ||
        [supplier.company_name, supplier.business_scope, supplier.email, supplier.contact]
          .join(" ")
          .toLowerCase()
          .includes(query),
      )
      .slice(0, 3);
  }, [contractors, directoryQuery]);
  const previewRows: Array<Pick<SavedSupplier, "id" | "company_name" | "email" | "business_scope" | "contact">> = matches;
  const displayedRecordCount = contractors.length;

  const activeRuns = history.filter((item) => item.status === "running" || item.status === "queued").length;
  const completedRuns = history.filter((item) => item.status === "done").length;
  const successRate = history.length ? Math.round((completedRuns / history.length) * 100) : 0;
  const latestRun = history[0];
  const progress = latestRun?.status === "done"
    ? 100
    : latestRun?.status === "running" && job?.id === latestRun.id && job.total > 0
      ? Math.round((job.current / job.total) * 100)
      : 0;

  const acceptFiles = (files: File[]) => {
    const accepted = files.filter((file) => isSupportedItbFile(file.name));
    if (accepted.length !== files.length) onError("Some selected files are not supported by JobList.");
    if (accepted.length) onFiles(accepted);
  };

  return (
    <>
      <section className="mx-auto w-full max-w-[1680px] py-7 sm:py-9">
        <div className="mb-5">
          <p className="font-mono text-[11px] uppercase tracking-[0.3em] text-rose">Workspace / Overview</p>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <h1 className="font-sans text-3xl font-semibold tracking-tight text-paper-50 sm:text-4xl">Dashboard</h1>
            <button
              onClick={onNewRun}
              disabled={running}
              className="project-action rounded-md px-3 py-1.5 font-sans text-xs font-bold shadow-sm transition disabled:cursor-not-allowed disabled:opacity-50"
            >
              + New Project
            </button>
          </div>
          <p className="mt-2 max-w-2xl font-sans text-sm leading-relaxed text-paper-200/85">
            Start a new ITB job, review saved runs, or manage your client and contractor directory.
          </p>
        </div>

        <AttendanceBanner storageKey={`dynaconsurv-attendance-${attendanceKey}`} visible={visible} />

        <div className="grid items-stretch gap-4 xl:grid-cols-3">
          <article {...cardHighlight} className="dashboard-interactive functional-card functional-purple workspace-card flex min-h-[310px] flex-col rounded-2xl border border-ink-700 bg-ink-900/90 p-5 shadow-2xl shadow-black/20">
            <div className="mb-4 flex items-center justify-between">
              <span className="functional-accent theme-tag rounded-md border border-red/30 bg-red/10 px-2 py-1 font-mono text-[11px] font-semibold tracking-[0.16em] text-red">JOBLIST</span>
              <span className="font-mono text-[10px] text-paper-200/55">01 / ITB PROCESSING</span>
            </div>
            <h2 className="font-sans text-lg font-semibold text-paper-50">Start a new ITB run</h2>
            <p className="mt-1 font-sans text-xs leading-relaxed text-paper-200/70">
              Upload bid files and generate a specification sheet.
            </p>

            <div className="mt-auto grid items-center gap-4 pt-5 sm:grid-cols-[1fr_auto]">
              <div
                onDragOver={(event) => {
                  event.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(event) => {
                  event.preventDefault();
                  setDragging(false);
                  acceptFiles(Array.from(event.dataTransfer.files));
                }}
                onClick={() => fileInput.current?.click()}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") fileInput.current?.click();
                }}
                role="button"
                tabIndex={0}
                aria-label="Upload ITB files"
                className={`functional-dropzone flex min-h-[108px] cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed px-3 py-4 text-center transition ${
                  dragging
                    ? "is-dragging border-red bg-red/10"
                    : "border-red/50 bg-space-900/70 hover:border-red hover:bg-red/5"
                }`}
              >
                <input
                  ref={fileInput}
                  type="file"
                  multiple
                  accept={ITB_FILE_ACCEPT}
                  className="hidden"
                  onChange={(event) => {
                    acceptFiles(Array.from(event.target.files ?? []));
                    event.target.value = "";
                  }}
                />
                <svg className="mb-2 h-5 w-5 text-red" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 16V4m0 0L8 8m4-4 4 4M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" />
                </svg>
                <span className="font-mono text-[11px] text-paper-50">Drop files or click to upload</span>
                <span className="mt-1 font-mono text-[9px] text-paper-200/55">DOCS · SHEETS · SLIDES · MEDIA</span>
              </div>

              <div className="flex flex-col items-center gap-3">
                <button
                  onClick={onNewRun}
                  disabled={running}
                  className="rounded-lg bg-maroon px-4 py-2 font-sans text-xs font-semibold text-paper-50 transition hover:bg-maroon-light disabled:cursor-not-allowed disabled:opacity-50"
                >
                  + New Run
                </button>
              </div>
            </div>
          </article>

          <article {...cardHighlight} className="dashboard-interactive functional-card functional-blue workspace-card flex min-h-[310px] flex-col rounded-2xl border border-ink-700 bg-ink-900/90 p-5 shadow-2xl shadow-black/20">
            <input
              type="text"
              name="dashboard_autofill_trap"
              autoComplete="username"
              aria-hidden="true"
              tabIndex={-1}
              style={{ display: "none" }}
            />
            <div className="mb-4 flex items-center justify-between gap-2">
              <span className="functional-accent theme-tag rounded-md border border-red/30 px-2 py-1 font-mono text-[11px] font-semibold tracking-[0.16em] text-red">CLIENT / CONTRACTOR LIST</span>
              <span className="font-mono text-[10px] text-paper-200/55">{directoryLoading ? "…" : <AnimatedCount value={displayedRecordCount} visible={visible} />} RECORDS</span>
            </div>
            <h2 className="font-sans text-lg font-semibold text-paper-50">Manage your directory</h2>
            <p className="mt-1 font-sans text-xs text-paper-200/70">Search, import and maintain reusable supplier records.</p>

            <div className="dashboard-search functional-control mt-4 flex items-center gap-2 rounded-lg border border-ink-700 bg-space-900/70 px-3 py-2 focus-within:border-rose">
              <svg className="h-4 w-4 shrink-0 text-paper-200/60" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" />
              </svg>
              <input
                ref={directorySearchRef}
                id="directory_search_input"
                name="directory_search_no_autofill"
                autoComplete="new-password"
                value={directoryQuery}
                onChange={(event) => setDirectoryQuery(event.target.value)}
                aria-label="Search contractors in directory preview"
                onKeyDown={(event) => {
                  if (event.key === "Enter") onOpenDirectory(directoryQuery);
                }}
                placeholder="Q Search contractors..."
                className="min-w-0 flex-1 bg-transparent font-mono text-[11px] text-paper-50 outline-none placeholder:text-paper-200/45"
              />
              <button onClick={() => onOpenDirectory(directoryQuery)} className="functional-accent font-mono text-[10px] text-red hover:text-rose">OPEN</button>
            </div>

            <div className="mt-3 flex-1 divide-y divide-ink-700/70 overflow-hidden rounded-lg border border-ink-700/70">
              {directoryLoading ? (
                Array.from({ length: 3 }, (_, index) => (
                  <div key={index} className="flex animate-pulse items-center gap-3 px-3 py-3">
                    <span className="h-8 w-8 rounded-full bg-ink-800" />
                    <span className="flex-1 space-y-2">
                      <span className="block h-2 w-2/5 rounded bg-ink-800" />
                      <span className="block h-2 w-3/5 rounded bg-ink-800" />
                    </span>
                    <span className="text-paper-200/50">···</span>
                  </div>
                ))
              ) : previewRows.length ? (
                previewRows.map((supplier) => (
                  <button
                    key={supplier.id}
                    onClick={() => onOpenDirectory(directoryQuery)}
                    className="theme-row flex w-full items-center gap-3 px-3 py-2.5 text-left transition"
                  >
                    <span className="theme-avatar flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-ink-700 font-mono text-[10px]">
                      {(supplier.company_name || "C").slice(0, 1).toUpperCase()}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-sans text-xs font-medium text-paper-50">{supplier.company_name || "Contractor"}</span>
                      <span className="block truncate font-mono text-[10px] text-paper-200/60">
                        {supplier.email || supplier.business_scope || supplier.contact || "No contact details"}
                      </span>
                    </span>
                    <span className="font-mono text-paper-200/45" aria-hidden="true">···</span>
                  </button>
                ))
              ) : (
                <div className="flex h-full min-h-[100px] items-center justify-center px-4 text-center font-mono text-[10px] text-paper-200/60">
                  {directoryQuery ? "No matching contractors found." : "No directory entries yet. Add your first contractor."}
                </div>
              )}
            </div>
          </article>

          <article {...cardHighlight} className="dashboard-interactive functional-card functional-green workspace-card flex min-h-[310px] flex-col rounded-2xl border border-ink-700 bg-ink-900/90 p-5 shadow-2xl shadow-black/20">
            <div className="flex items-center justify-between">
              <span className="functional-accent font-mono text-[11px] font-semibold tracking-[0.16em] text-paper-200">SAVED RUNS</span>
              <span className="font-mono text-paper-200/40" aria-hidden="true">···</span>
            </div>
            <h2 className="mt-2 font-sans text-lg font-semibold text-paper-50">Activity &amp; Overview</h2>

            <div className="mt-4 grid flex-1 grid-cols-2 gap-4">
              <div className="border-r border-ink-700 pr-4">
                <div className="flex items-baseline gap-2">
                  <span className="font-sans text-3xl font-semibold text-paper-50"><AnimatedCount value={activeRuns} visible={visible} /></span>
                  <span className="font-mono text-[11px] text-paper-200/70">Active</span>
                </div>
                <p className="mt-1 truncate font-mono text-[11px] text-paper-200/75" title={latestRun?.title}>
                  {latestRun?.title ?? "No saved runs"}
                </p>
                <div className="mt-4 flex items-center justify-between font-mono text-[10px]">
                  <span className="text-paper-200/60">Latest run</span>
                  <span className={latestRun?.status === "done" ? "text-teal" : "text-paper-200/65"}>
                    {latestRun?.status === "done" ? "Success" : latestRun?.status ?? "Idle"}
                  </span>
                </div>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ink-800">
                  <div
                    className={`h-full rounded-full transition-all ${latestRun?.status === "done" ? "bg-teal" : "bg-red"}`}
                    style={{ width: `${progress}%` }}
                  />
                </div>
                <div className="mt-2 flex justify-between font-mono text-[9px] text-paper-200/55">
                  <span>{successRate}% success</span>
                  <span>{latestRun ? relativeTime(latestRun.created_at) : "—"}</span>
                </div>
              </div>

              <div className="min-w-0">
                <p className="mb-1 font-mono text-[10px] text-paper-200/60">JobList activity</p>
                <ActivityChart history={history} />
                <p className="mt-2 font-sans text-xs font-medium text-paper-50">Recent Activity</p>
                <ul className="mt-2 space-y-2">
                  {history.slice(0, 2).map((item) => (
                    <li key={item.id} className="flex min-w-0 items-start gap-2">
                      <span className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${item.status === "done" ? "bg-teal" : item.status === "error" ? "bg-danger" : "bg-red"}`} />
                      <span className="min-w-0 flex-1 truncate font-mono text-[9px] text-paper-200/70">{item.title}</span>
                      <span className="shrink-0 font-mono text-[9px] text-paper-200/45">{relativeTime(item.created_at)}</span>
                    </li>
                  ))}
                  {history.length === 0 && (
                    <li className="font-mono text-[10px] text-paper-200/55">JobList activity will appear here.</li>
                  )}
                </ul>
              </div>
            </div>
          </article>
        </div>

        <footer className="mt-7 border-t border-ink-700/70 pt-4 font-mono text-[10px] text-paper-200/50">
          DYNA CONSURV · local pipeline · powered by Gemini, OpenAI &amp; Anthropic
        </footer>
      </section>
    </>
  );
}
