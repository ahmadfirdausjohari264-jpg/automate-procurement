import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

type ThemePreference = "light" | "dark" | "system";
type ResolvedTheme = "light" | "dark";
const STORAGE_KEY = "procurement-theme";
const DURATION = 750;

function readPreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored === "light" || stored === "dark" ? stored : "system";
  } catch (error) {
    console.warn("Could not read the theme preference.", error);
    return "system";
  }
}

function resolveTheme(preference: ThemePreference): ResolvedTheme {
  return preference === "system"
    ? window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
    : preference;
}

function applyTheme(theme: ResolvedTheme) {
  document.documentElement.dataset.theme = theme;
}

export function initializeTheme() {
  applyTheme(resolveTheme(readPreference()));
}

export function useTheme() {
  const [preference, setPreference] = useState<ThemePreference>(readPreference);
  const preferenceRef = useRef(preference);
  const activeTransition = useRef<ViewTransition | null>(null);
  const changeId = useRef(0);

  const stopTransition = () => {
    changeId.current += 1;
    const transition = activeTransition.current;
    activeTransition.current = null;
    transition?.skipTransition();
    document.documentElement.classList.remove("theme-transitioning");
  };

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onSystemChange = () => {
      if (preferenceRef.current === "system") {
        stopTransition();
        applyTheme(resolveTheme("system"));
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY && event.key !== null) return;
      stopTransition();
      const next = readPreference();
      preferenceRef.current = next;
      setPreference(next);
      applyTheme(resolveTheme(next));
    };
    media.addEventListener("change", onSystemChange);
    window.addEventListener("storage", onStorage);
    return () => {
      stopTransition();
      media.removeEventListener("change", onSystemChange);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const selectTheme = (next: ThemePreference, point: { x: number; y: number } | null) => {
    stopTransition();
    const id = changeId.current;
    const theme = resolveTheme(next);
    const currentTheme = document.documentElement.dataset.theme;
    preferenceRef.current = next;
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch (error) {
      console.warn("Could not save the theme preference.", error);
    }

    if (
      theme === currentTheme ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      !document.startViewTransition
    ) {
      setPreference(next);
      applyTheme(theme);
      return;
    }

    const root = document.documentElement;
    const width = window.innerWidth;
    const height = window.innerHeight;
    const x = point?.x ?? width / 2;
    const y = point?.y ?? height / 2;
    const radius = Math.hypot(
      Math.max(Math.abs(x), Math.abs(width - x)),
      Math.max(Math.abs(y), Math.abs(height - y)),
    );
    root.classList.add("theme-transitioning");

    let transition: ViewTransition;
    try {
      transition = document.startViewTransition(() => {
        if (id !== changeId.current) return;
        flushSync(() => {
          setPreference(next);
          applyTheme(theme);
        });
      });
    } catch (error) {
      root.classList.remove("theme-transitioning");
      console.warn("Theme transition could not be started.", error);
      setPreference(next);
      applyTheme(theme);
      return;
    }
    activeTransition.current = transition;
    void transition.ready.then(() => {
      if (id !== changeId.current) return;
      try {
        root.animate(
          [
            { clipPath: `circle(0px at ${x}px ${y}px)` },
            { clipPath: `circle(${radius}px at ${x}px ${y}px)` },
          ],
          {
            duration: DURATION,
            easing: "cubic-bezier(0.4, 0, 0.2, 1)",
            fill: "both",
            pseudoElement: "::view-transition-new(root)",
          },
        );
      } catch (error) {
        console.warn("Theme reveal could not be animated.", error);
        transition.skipTransition();
      }
    }, (error: unknown) => {
      if (id === changeId.current && !(error instanceof DOMException && error.name === "AbortError")) {
        console.warn("Theme transition could not be displayed.", error);
      }
    });
    void transition.finished.then(
      () => {
        if (activeTransition.current !== transition) return;
        activeTransition.current = null;
        root.classList.remove("theme-transitioning");
      },
      (error: unknown) => {
        if (activeTransition.current !== transition) return;
        activeTransition.current = null;
        root.classList.remove("theme-transitioning");
        console.error("Theme transition failed.", error);
        setPreference(next);
        applyTheme(theme);
      },
    );
  };

  return { preference, selectTheme };
}

export default function ThemeSwitcher({ preference, onSelect }: {
  preference: ThemePreference;
  onSelect: (preference: ThemePreference, point: { x: number; y: number } | null) => void;
}) {
  const options: { value: ThemePreference; label: string; icon: React.ReactNode }[] = [
    { value: "light", label: "Light theme", icon: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42" /></> },
    { value: "dark", label: "Dark theme", icon: <path d="M20 15.5A8.5 8.5 0 0 1 8.5 4a8.5 8.5 0 1 0 11.5 11.5Z" /> },
    { value: "system", label: "System theme", icon: <><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 21h8m-4-4v4" /></> },
  ];
  return (
    <div role="group" aria-label="Theme preference" className="flex items-center rounded-full border border-ink-700 bg-ink-800 p-1">
      {options.map(({ value, label, icon }) => (
        <button
          key={value}
          type="button"
          title={label}
          aria-label={label}
          aria-pressed={preference === value}
          onClick={(event) => onSelect(value, event.detail > 0 && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
            ? { x: event.clientX, y: event.clientY }
            : null)}
          className={`flex h-7 w-7 items-center justify-center rounded-full transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose ${preference === value ? "bg-[#d91e2a] text-white" : "text-paper-200 hover:bg-ink-700 hover:text-paper-50"}`}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icon}</svg>
        </button>
      ))}
    </div>
  );
}
