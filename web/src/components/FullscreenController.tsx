import { useEffect, useState } from "react";

type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
  mozFullScreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
  mozCancelFullScreen?: () => Promise<void> | void;
};

type FullscreenRoot = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
  mozRequestFullScreen?: () => Promise<void> | void;
};

export default function FullscreenController() {
  const [error, setError] = useState("");

  useEffect(() => {
    const doc: FullscreenDocument = document;
    const root: FullscreenRoot = document.documentElement;
    let pending = false;
    let mounted = true;

    const fullscreenElement = () =>
      doc.fullscreenElement || doc.webkitFullscreenElement || doc.mozFullScreenElement;

    const syncFullscreen = () => {
      if (fullscreenElement()) {
        root.dataset.fullscreen = "true";
      } else {
        delete root.dataset.fullscreen;
      }
    };

    const changeFullscreen = (exit: boolean) => {
      if (pending) return;
      const action = exit
        ? doc.exitFullscreen || doc.webkitExitFullscreen || doc.mozCancelFullScreen
        : root.requestFullscreen || root.webkitRequestFullscreen || root.mozRequestFullScreen;
      if (!action) {
        setError("Fullscreen is not supported by this browser.");
        return;
      }

      pending = true;
      setError("");
      try {
        const result = exit ? action.call(doc) : action.call(root);
        Promise.resolve(result).catch((cause: unknown) => {
          if (mounted) {
            const detail = cause instanceof Error ? ` ${cause.message}` : "";
            setError(`Could not ${exit ? "exit" : "enter"} fullscreen.${detail}`);
          }
        }).finally(() => {
          pending = false;
        });
      } catch (cause) {
        pending = false;
        const detail = cause instanceof Error ? ` ${cause.message}` : "";
        setError(`Could not ${exit ? "exit" : "enter"} fullscreen.${detail}`);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        if (!event.repeat) changeFullscreen(Boolean(fullscreenElement()));
      } else if (event.key === "Escape" && fullscreenElement()) {
        changeFullscreen(true);
      }
    };

    const events = ["fullscreenchange", "webkitfullscreenchange", "mozfullscreenchange"];
    const errorEvents = ["fullscreenerror", "webkitfullscreenerror", "mozfullscreenerror"];
    const onFullscreenError = () => setError("Fullscreen request was rejected by the browser.");
    events.forEach((event) => document.addEventListener(event, syncFullscreen));
    errorEvents.forEach((event) => document.addEventListener(event, onFullscreenError));
    window.addEventListener("keydown", onKeyDown, true);
    syncFullscreen();
    return () => {
      mounted = false;
      events.forEach((event) => document.removeEventListener(event, syncFullscreen));
      errorEvents.forEach((event) => document.removeEventListener(event, onFullscreenError));
      window.removeEventListener("keydown", onKeyDown, true);
      delete root.dataset.fullscreen;
    };
  }, []);

  return error ? (
    <div role="alert" className="fixed bottom-5 right-5 z-[120] flex max-w-lg items-start gap-3 rounded-xl border border-danger/40 bg-ink-900 px-4 py-3 shadow-2xl">
      <p className="flex-1 font-mono text-xs leading-relaxed text-paper-50">{error}</p>
      <button type="button" onClick={() => setError("")} aria-label="Dismiss fullscreen error" className="text-paper-200/55 transition hover:text-paper-50">×</button>
    </div>
  ) : null;
}
