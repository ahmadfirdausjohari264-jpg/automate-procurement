import { useEffect, useState } from "react";
import { login, register, type AuthSession } from "../api";
import DynaBrand from "./DynaBrand";

const PASSWORD_ERROR = "Incorrect password please re-enter";
const inputClass = "auth-input w-full rounded-lg border px-3 py-2 font-mono text-sm focus:outline-none";

function PasswordInput({ label, value, onChange, invalid, autoComplete }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  invalid: boolean;
  autoComplete: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <label className="mt-4 flex flex-col gap-1.5">
      <span className="font-mono text-[10px] uppercase tracking-wide text-paper-200/85">{label}</span>
      <span className="relative">
        <input
          type={visible ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          aria-invalid={invalid}
          className={`${inputClass} pr-12 ${invalid ? "border-danger" : "border-ink-700"}`}
        />
        <button
          type="button"
          onClick={() => setVisible((previous) => !previous)}
          aria-label={`${visible ? "Hide" : "Show"} ${label.toLowerCase()}`}
          aria-pressed={visible}
          className="auth-eye auth-link absolute inset-y-0 right-0 px-3 text-paper-200/80"
        >
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
            <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z" />
            <circle cx="12" cy="12" r="3" />
            {!visible && <path d="M4 4l16 16" />}
          </svg>
        </button>
      </span>
    </label>
  );
}

export default function Login({ onSuccess, notice, themeSwitcher }: {
  onSuccess: (session: AuthSession) => void;
  notice: string | null;
  themeSwitcher: React.ReactNode;
}) {
  const [registering, setRegistering] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(notice);
  const passwordInvalid = error === PASSWORD_ERROR;

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setMessage((current) => current === notice ? null : current), 8000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const switchView = (next: boolean) => {
    setRegistering(next);
    setPassword("");
    setConfirmPassword("");
    setError(null);
    setMessage(null);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim()) {
      setError("Enter your username.");
      return;
    }
    if (registering && (password !== confirmPassword || password.length < 8 ||
      !/[A-Za-z]/.test(password) || !/[0-9]/.test(password) ||
      new TextEncoder().encode(password).length > 72 ||
      password.toLowerCase() === username.trim().toLowerCase())) {
      setError(PASSWORD_ERROR);
      return;
    }
    if (!password) {
      setError("Enter your username and password.");
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      if (registering) {
        await register(username.trim(), password, confirmPassword);
        switchView(false);
        setMessage("Account created. Please sign in.");
      } else {
        onSuccess(await login(username.trim(), password));
      }
    } catch (e) {
      let msg = e instanceof Error && e.name === "TimeoutError"
        ? "The server did not respond. Check that the backend is running, then try again."
        : e instanceof Error ? e.message : String(e);
      try {
        const parsed = JSON.parse(msg);
        if (typeof parsed?.detail === "string") msg = parsed.detail;
      } catch {
        // The server may return a plain-text message.
      }
      setError(msg || (registering ? "Registration failed." : "Login failed."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-page relative isolate flex min-h-screen items-center justify-center bg-grid px-6 pb-8 pt-20">
      <div aria-hidden="true" className="ambient-orbs"><span /><span /></div>
      <div aria-hidden="true" className="auth-watermark">
        <div className="auth-watermark-aura" />
        <div className="auth-watermark-image" />
      </div>
      <div className="absolute right-6 top-4 z-10">{themeSwitcher}</div>
      <div className="relative z-10 grid w-full max-w-5xl items-center gap-10 lg:grid-cols-[1fr_24rem]">
        <div className="auth-showcase hidden lg:block">
          <DynaBrand />
          <p className="mt-8 font-mono text-xs uppercase tracking-[0.3em] text-rose">Procurement workspace</p>
          <h2 className="mt-4 max-w-xl font-sans text-4xl font-semibold leading-tight text-paper-50">From bid documents to supplier-ready requests.</h2>
          <p className="mt-4 max-w-md text-sm leading-relaxed text-paper-200">Organize tender details, technical specifications, suppliers and email drafts in one workspace.</p>
          <div className="mt-6 flex flex-wrap gap-2 font-mono text-[10px] uppercase tracking-wide text-paper-200">
            <span className="rounded-full border border-rose/30 bg-rose/5 px-3 py-1.5">ITB processing</span>
            <span className="rounded-full border border-rose/30 bg-rose/5 px-3 py-1.5">Supplier directory</span>
            <span className="rounded-full border border-rose/30 bg-rose/5 px-3 py-1.5">RFQ drafts</span>
          </div>
        </div>
      <div className="mx-auto w-full max-w-sm">
        <div className="mb-6 flex justify-center"><DynaBrand /></div>
        <form onSubmit={submit} noValidate className="auth-card rounded-2xl border p-6">
          <p className="font-mono text-xs uppercase tracking-[0.3em] text-rose/80">{registering ? "Create account" : "Sign in"}</p>
          <h1 className="mt-2 font-mono text-xl font-semibold text-paper-50">{registering ? "Join V-SMART" : "Welcome back"}</h1>
          <label className="mt-5 flex flex-col gap-1.5">
            <span className="font-mono text-[10px] uppercase tracking-wide text-paper-200/85">username</span>
            <input autoFocus value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" maxLength={100} className={`${inputClass} border-ink-700`} />
          </label>
          <PasswordInput label="Password" value={password} onChange={setPassword} invalid={passwordInvalid} autoComplete={registering ? "new-password" : "current-password"} />
          {registering ? (
            <>
              <PasswordInput label="Confirm Password" value={confirmPassword} onChange={setConfirmPassword} invalid={passwordInvalid} autoComplete="new-password" />
              <p className="mt-2 font-mono text-[10px] text-paper-200/80">At least 8 characters, including a letter and a number.</p>
            </>
          ) : (
            <div className="mt-2 text-right">
              <button type="button" onClick={() => { setError(null); setMessage("Please contact an administrator to reset your password."); }} className="auth-link font-mono text-xs text-rose hover:underline">Forgot Password?</button>
            </div>
          )}
          {error && <p role="alert" className="mt-4 rounded-lg border border-danger/30 bg-danger/5 p-3 font-mono text-xs text-danger">{error}</p>}
          {message && <p role="status" className="mt-4 rounded-lg border border-rose/30 bg-ink-950/60 p-3 font-mono text-xs text-paper-50">{message}</p>}
          <button type="submit" disabled={busy} className="auth-submit mt-5 w-full rounded-lg px-6 py-2.5 font-mono text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">
            {busy ? "PLEASE WAIT…" : registering ? "CREATE ACCOUNT" : "SIGN IN"}
          </button>
          <p className="mt-4 text-center font-mono text-[11px] leading-relaxed text-paper-200/80">
            {registering ? "Already have an account? " : "Don't have an account? "}
            <button type="button" disabled={busy} onClick={() => switchView(!registering)} className="auth-link text-rose hover:underline">{registering ? "Sign In" : "Create Account"}</button>
          </p>
        </form>
      </div>
      </div>
    </div>
  );
}
