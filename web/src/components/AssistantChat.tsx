import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { sendAssistantChat, type AssistantMessage } from "../api";

const suggestions = [
  "How do I summarise a tender?",
  "Explain a valve specification",
  "Help me improve an RFQ email",
];

function recentConversation(messages: AssistantMessage[], question: string): AssistantMessage[] {
  const recent: AssistantMessage[] = [];
  let length = question.length;
  for (let i = messages.length - 2; i >= 0 && recent.length < 20; i -= 2) {
    const pair = messages.slice(i, i + 2);
    const pairLength = pair[0].text.length + pair[1].text.length;
    if (pair.some((message) => message.text.length > 12000) || length + pairLength > 48000) break;
    recent.unshift(...pair);
    length += pairLength;
  }
  return [...recent, { role: "user", text: question }];
}

export default function AssistantChat({ shortcutDisabled = false }: { shortcutDisabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [hasOpened, setHasOpened] = useState(false);
  const [question, setQuestion] = useState("");
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const draftRef = useRef<HTMLTextAreaElement>(null);
  const minimizedRef = useRef<HTMLButtonElement>(null);
  const minimizeButtonRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => () => controllerRef.current?.abort(), []);

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (!shortcutDisabled && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        inputRef.current?.focus();
      } else if (event.key === "Escape" && open) {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [open, shortcutDisabled]);

  useEffect(() => {
    if (open) {
      if (draftRef.current?.disabled) minimizeButtonRef.current?.focus();
      else draftRef.current?.focus();
    }
    else if (hasOpened) minimizedRef.current?.focus();
  }, [open, hasOpened]);

  useEffect(() => {
    const content = contentRef.current;
    if (content) content.scrollTop = content.scrollHeight;
  }, [open, messages, pending]);

  const send = async () => {
    const text = question.trim();
    if (!text || controllerRef.current) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    setHasOpened(true);
    setOpen(true);
    setBusy(true);
    setPending(text);
    setQuestion("");
    setError("");
    let timedOut = false;
    const timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 75000);
    try {
      const reply = await sendAssistantChat(recentConversation(messages, text), controller.signal);
      if (controller.signal.aborted) return;
      setMessages((current) => [...current, { role: "user", text }, { role: "assistant", text: reply }]);
    } catch (cause) {
      if (controller.signal.aborted && !timedOut) return;
      setQuestion(text);
      setError(timedOut ? "Gemini did not respond in time. Please try again."
        : cause instanceof Error ? cause.message : "Could not contact Gemini. Please try again.");
    } finally {
      window.clearTimeout(timer);
      if (!controller.signal.aborted || timedOut) {
        controllerRef.current = null;
        setPending("");
        setBusy(false);
      }
    }
  };

  return (
    <>
      <div className="assistant-launcher flex min-w-0 flex-1 items-center rounded-lg border">
        <span className="assistant-sparkle ml-3 shrink-0" aria-hidden="true">✦</span>
        <input
          ref={inputRef}
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (question.trim()) void send();
              else { setHasOpened(true); setOpen(true); }
            }
          }}
          disabled={busy}
          maxLength={12000}
          placeholder="Ask away..."
          aria-label="Ask V-SMART assistant"
          aria-controls="assistant-chat"
          aria-expanded={open}
          className="min-w-0 flex-1 bg-transparent px-2.5 py-2 font-sans text-xs text-paper-50 outline-none placeholder:text-paper-200/75"
        />
        <kbd className="hidden shrink-0 rounded border border-ink-700 px-1.5 py-0.5 font-mono text-[9px] text-paper-200/60 xl:block">Ctrl + K</kbd>
        <button
          type="button"
          onClick={() => { setHasOpened(true); setOpen((current) => !current); }}
          aria-label={open ? "Minimize assistant" : "Open assistant"}
          aria-expanded={open}
          aria-controls="assistant-chat"
          className="assistant-launcher-button mx-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-rose transition hover:bg-red/10"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
        </button>
      </div>
      {open && createPortal(
        <aside id="assistant-chat" role="region" aria-label="V-SMART assistant" className="assistant-panel">
          <div className="assistant-panel-header flex items-start gap-3 border-b px-5 py-4">
            <div className="assistant-mark flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-lg" aria-hidden="true">✦</div>
            <div className="min-w-0 flex-1">
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-rose">V-SMART / ASSISTANT</p>
              <h2 className="mt-1 font-sans text-sm font-semibold text-paper-50">Your procurement copilot</h2>
            </div>
            <button ref={minimizeButtonRef} type="button" onClick={() => setOpen(false)} aria-label="Minimize assistant" title="Minimize assistant" className="assistant-close flex h-8 w-8 items-center justify-center rounded-lg text-paper-200 transition hover:bg-ink-800 hover:text-paper-50">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M5 12h14" /></svg>
            </button>
          </div>
          <div ref={contentRef} className="assistant-panel-content min-h-0 flex-1 overflow-y-auto px-5 py-6">
            {!messages.length && !pending && <>
            <div className="assistant-intro rounded-2xl border p-4">
              <span className="assistant-preview-badge inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-mono text-[9px] uppercase tracking-wider"><span className="h-1.5 w-1.5 rounded-full bg-rose" /> Gemini assistant</span>
              <h3 className="mt-4 font-sans text-lg font-semibold leading-snug text-paper-50">A little help goes a long way.</h3>
              <p className="mt-2 text-sm leading-relaxed text-paper-200">Ask about tender requirements, specifications, or your next RFQ.</p>
            </div>
            <p className="mb-3 mt-6 font-mono text-[10px] uppercase tracking-[0.16em] text-paper-200/70">Try asking</p>
            <div className="space-y-2">
              {suggestions.map((suggestion) => (
                <button key={suggestion} type="button" onClick={() => { setQuestion(suggestion); draftRef.current?.focus(); }} className="assistant-suggestion flex w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-3 text-left text-xs text-paper-50 transition">
                  <span>{suggestion}</span><span className="text-rose" aria-hidden="true">↗</span>
                </button>
              ))}
            </div>
            <p className="mt-5 text-xs leading-relaxed text-paper-200/80">Paste any text you want to discuss. Documents and drafts are not included automatically.</p>
            </>}
            <div className="space-y-4" aria-live="polite">
              {messages.map((message, index) => (
                <div key={index} className={`assistant-message rounded-xl border p-3 ${message.role === "user" ? "assistant-message-user ml-6" : "mr-6"}`}>
                  <p className="mb-1.5 font-mono text-[9px] uppercase tracking-wider text-rose">{message.role === "user" ? "You" : "Gemini"}</p>
                  <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-paper-50">{message.text}</p>
                </div>
              ))}
              {pending && <div className="assistant-message assistant-message-user ml-6 rounded-xl border p-3"><p className="mb-1.5 font-mono text-[9px] uppercase tracking-wider text-rose">You</p><p className="whitespace-pre-wrap break-words text-sm text-paper-50">{pending}</p></div>}
              {busy && <p className="font-mono text-xs text-paper-200">Gemini is thinking…</p>}
            </div>
          </div>
          <div className="assistant-panel-footer border-t px-5 pb-5 pt-4">
            {error && <p role="alert" className="mb-3 text-xs text-danger">{error}</p>}
            <form onSubmit={(event) => { event.preventDefault(); void send(); }} className="assistant-compose rounded-xl border p-3">
              <textarea ref={draftRef} value={question} onChange={(event) => setQuestion(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} disabled={busy} maxLength={12000} rows={3} placeholder="Ask a procurement question..." aria-label="Your question" className="w-full resize-none bg-transparent font-sans text-sm text-paper-50 outline-none placeholder:text-paper-200/60" />
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="font-mono text-[9px] uppercase tracking-wide text-paper-200/70">Gemini</span>
                <div className="flex items-center gap-2">
                  {messages.length > 0 && <button type="button" disabled={busy} onClick={() => { setMessages([]); setQuestion(""); setError(""); }} className="rounded-lg px-2 py-1.5 font-mono text-[10px] text-paper-200 hover:text-paper-50 disabled:opacity-50">Clear chat</button>}
                  <button type="submit" disabled={busy || !question.trim()} className="assistant-send rounded-lg px-3 py-1.5 font-mono text-[10px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">Send ↑</button>
                </div>
              </div>
            </form>
            <p className="mt-3 text-[10px] leading-relaxed text-paper-200/70">Your messages and recent chat are sent to Gemini. No documents or drafts are included automatically. Verify AI responses.</p>
          </div>
        </aside>,
        document.body,
      )}
      {!open && hasOpened && createPortal(
        <button
          ref={minimizedRef}
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Restore V-SMART assistant"
          aria-expanded={false}
          aria-controls="assistant-chat"
          className="assistant-minimized flex items-center gap-3 px-4 py-3 text-left transition hover:border-rose/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose"
        >
          <span className="assistant-mark flex h-8 w-8 shrink-0 items-center justify-center rounded-lg" aria-hidden="true">✦</span>
          <span className="min-w-0 flex-1">
            <span className="block font-sans text-xs font-semibold text-paper-50">V-SMART Assistant</span>
            <span className="mt-0.5 block font-mono text-[9px] text-paper-200">{busy ? "Gemini is thinking…" : "Open chat"}</span>
          </span>
          <span className="text-sm text-paper-200" aria-hidden="true">⌃</span>
        </button>,
        document.body,
      )}
    </>
  );
}
