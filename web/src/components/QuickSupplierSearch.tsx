import { useEffect, useMemo, useRef, useState } from "react";
import { createSupplier, listSuppliers, searchSuppliersByName } from "../api";
import type { SavedSupplier, Supplier } from "../types";

function HighlightMatch({ text, query }: { text: string; query: string }) {
  const trimmedQuery = query.trim();
  if (!trimmedQuery) return <>{text}</>;
  const escapedQuery = trimmedQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(${escapedQuery})`, "ig"));
  return (
    <>
      {parts.map((part, index) =>
        part.toLowerCase() === trimmedQuery.toLowerCase()
          ? <mark key={`${part}-${index}`} className="rounded-sm bg-[#9E0000]/70 text-white">{part}</mark>
          : part,
      )}
    </>
  );
}

function supplierTags(value: unknown): string[] {
  const tags = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/[;,\n]+/)
      : [];
  return tags
    .filter((tag): tag is string => typeof tag === "string")
    .map((tag) => tag.trim())
    .filter(Boolean);
}

export default function QuickSupplierSearch({
  onError,
  onSaved,
}: {
  onError: (msg: string) => void;
  onSaved?: () => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [loading, setLoading] = useState(false);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [itemName, setItemName] = useState("");
  const [backend, setBackend] = useState<string | null>(null);
  const [savedKeys, setSavedKeys] = useState<Set<number>>(new Set());
  const [directorySuppliers, setDirectorySuppliers] = useState<SavedSupplier[]>([]);
  const [directoryLoading, setDirectoryLoading] = useState(true);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [activeSuggestion, setActiveSuggestion] = useState(-1);
  const searchContainerRef = useRef<HTMLDivElement>(null);

  const suggestions = useMemo(() => {
    const query = name.trim().toLowerCase();
    if (!query) return [];
    return directorySuppliers
      .filter((supplier) => {
        const tags = supplierTags(supplier.tags);
        return [
          supplier.company_name,
          supplier.business_scope,
          supplier.notes,
          ...tags,
        ].some((value) => typeof value === "string" && value.toLowerCase().includes(query));
      })
      .slice(0, 8);
  }, [directorySuppliers, name]);

  useEffect(() => {
    let cancelled = false;
    setDirectoryLoading(true);
    listSuppliers()
      .then((items) => {
        if (!cancelled) setDirectorySuppliers(items);
      })
      .catch((err: unknown) => {
        if (!cancelled) onError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setDirectoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [onError]);

  useEffect(() => {
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!searchContainerRef.current?.contains(event.target as Node)) {
        setSuggestionsOpen(false);
        setActiveSuggestion(-1);
      }
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => document.removeEventListener("mousedown", closeOnOutsideClick);
  }, []);

  const run = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setLoading(true);
    setSuppliers([]);
    try {
      const res = await searchSuppliersByName(name.trim(), description.trim());
      setItemName(res.item_name);
      setSuppliers(res.suppliers ?? []);
      setBackend(res.backend ?? null);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const save = async (idx: number, s: Supplier) => {
    try {
      const saved = await createSupplier({
        company_name: s.company_name ?? "",
        business_scope: description.trim(),
        website: s.website ?? "",
        email: s.email ?? "",
        contact: s.contact ?? "",
        source: s.source ?? "",
        notes: itemName ? `found for ${itemName}` : "",
        tags: [],
      });
      setDirectorySuppliers((current) => [saved, ...current.filter((item) => item.id !== saved.id)]);
      setSavedKeys((prev) => new Set(prev).add(idx));
      onSaved?.();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="glass-card rounded-2xl border border-ink-700 bg-ink-900/70 p-6">
      <form onSubmit={run} className="space-y-3">
        <div>
          <label htmlFor="quick-supplier-item-name" className="font-mono text-xs uppercase tracking-wide text-paper-200/85">Item name</label>
          <div className="relative mt-1" ref={searchContainerRef}>
            <input
              id="quick-supplier-item-name"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={suggestionsOpen && name.trim().length > 0}
              aria-controls="quick-supplier-item-suggestions"
              aria-activedescendant={activeSuggestion >= 0 ? `quick-supplier-item-option-${activeSuggestion}` : undefined}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setSuggestionsOpen(Boolean(e.target.value.trim()));
                setActiveSuggestion(-1);
              }}
              onFocus={() => {
                if (name.trim()) setSuggestionsOpen(true);
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown" && suggestions.length) {
                  event.preventDefault();
                  setSuggestionsOpen(true);
                  setActiveSuggestion((current) => (current + 1) % suggestions.length);
                } else if (event.key === "ArrowUp" && suggestions.length) {
                  event.preventDefault();
                  setSuggestionsOpen(true);
                  setActiveSuggestion((current) => (current <= 0 ? suggestions.length - 1 : current - 1));
                } else if (event.key === "Escape") {
                  setSuggestionsOpen(false);
                  setActiveSuggestion(-1);
                } else if (event.key === "Enter" && suggestionsOpen && suggestions.length) {
                  event.preventDefault();
                  const selected = suggestions[activeSuggestion >= 0 ? activeSuggestion : 0];
                  setName(selected.company_name || selected.business_scope);
                  setSuggestionsOpen(false);
                  setActiveSuggestion(-1);
                }
              }}
              placeholder="e.g. centrifugal pump"
              className="w-full rounded-lg border border-ink-600 bg-ink-800 px-3 py-2 pr-10 font-mono text-sm text-paper-100"
            />
            {(directoryLoading || loading) && (
              <span
                aria-label={directoryLoading ? "Loading supplier directory" : "Searching suppliers"}
                className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin rounded-full border-2 border-paper-200/20 border-t-teal"
              />
            )}
            {suggestionsOpen && name.trim() && (
              <div
                id="quick-supplier-item-suggestions"
                role="listbox"
                className="absolute left-0 right-0 top-full z-50 mt-1 max-h-60 overflow-y-auto rounded-lg border border-[#9E0000]/60 bg-ink-900 shadow-2xl"
              >
                {directoryLoading ? (
                  <p className="px-3 py-2.5 font-mono text-xs text-paper-200/65">Loading supplier directory…</p>
                ) : suggestions.length ? (
                  suggestions.map((supplier, index) => {
                    const title = supplier.company_name || supplier.business_scope || "Supplier";
                    const tags = supplierTags(supplier.tags);
                    const detail = [...new Set([supplier.business_scope, ...tags].filter(Boolean))].join(" · ");
                    return (
                      <button
                        key={supplier.id}
                        id={`quick-supplier-item-option-${index}`}
                        type="button"
                        role="option"
                        aria-selected={activeSuggestion === index}
                        onMouseEnter={() => setActiveSuggestion(index)}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => {
                          setName(title);
                          setSuggestionsOpen(false);
                          setActiveSuggestion(-1);
                        }}
                        className={`block w-full px-3 py-2 text-left transition ${
                          activeSuggestion === index
                            ? "bg-maroon-800 text-paper-50"
                            : "text-paper-100 hover:bg-maroon-800 hover:text-paper-50"
                        }`}
                      >
                        <span className="block truncate font-mono text-xs font-semibold">
                          <HighlightMatch text={title} query={name} />
                        </span>
                        {detail && (
                          <span className="mt-0.5 block truncate font-mono text-[10px] text-paper-200/60">
                            <HighlightMatch text={detail} query={name} />
                          </span>
                        )}
                      </button>
                    );
                  })
                ) : (
                  <p className="px-3 py-2.5 font-mono text-xs text-paper-200/65">
                    No matching items found. Continue typing to search online...
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
        <div>
          <label className="font-mono text-xs uppercase tracking-wide text-paper-200/85">Description (optional)</label>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="optional context"
            className="mt-1 w-full rounded-lg border border-ink-600 bg-ink-800 px-3 py-2 font-mono text-sm text-paper-100"
          />
        </div>
        <button
          type="submit"
          disabled={loading || !name.trim()}
          className="rounded-lg bg-maroon px-5 py-2.5 font-mono text-xs font-semibold text-paper-50 disabled:opacity-50"
        >
          {loading ? "SEARCHING…" : "FIND SUPPLIERS"}
        </button>
      </form>

      {suppliers.length > 0 && (
        <div className="mt-5 max-h-[60vh] overflow-auto rounded-xl border border-ink-800 bg-ink-900">
          <table className="w-full min-w-[620px] border-collapse text-left">
            <thead className="sticky top-0 bg-space-900 font-mono text-[10px] uppercase tracking-wider text-paper-200/75">
              <tr>
                <th className="px-3 py-3">ID</th>
                <th className="px-3 py-3">NAME</th>
                <th className="px-3 py-3">BUSINESS / SCOPE + CONTACT</th>
                <th className="px-3 py-3">SOURCE / ACTIONS</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5 font-mono text-xs">
              {suppliers.map((s, i) => (
                <tr key={`${s.company_name}-${i}`} className="transition-colors hover:bg-ink-800">
                  <td className="px-3 py-3 text-paper-200/60">{i + 1}</td>
                  <td className="px-3 py-3 font-semibold text-paper-50">{s.company_name || "—"}</td>
                  <td className="px-3 py-3 text-paper-200/85">
                    <div>{description || itemName}</div>
                    <div className="mt-1 flex gap-3 text-[10px] text-paper-200/65">
                      {s.contact && <span>{s.contact}</span>}
                      {s.email && <a href={`mailto:${s.email}`} className="hover:text-paper-50">{s.email}</a>}
                    </div>
                  </td>
                  <td className="px-3 py-3">
                    {s.source && (
                      <a
                        href={s.source}
                        target="_blank"
                        rel="noreferrer"
                        className="block max-w-36 truncate text-[10px] text-rose/80 hover:underline"
                      >
                        source
                      </a>
                    )}
                    {s.website && (
                      <a
                        href={s.website.startsWith("http") ? s.website : `https://${s.website}`}
                        target="_blank"
                        rel="noreferrer"
                        className="block max-w-36 truncate text-[10px] text-paper-200/65 hover:text-paper-50"
                      >
                        {s.website.replace(/^https?:\/\//, "")}
                      </a>
                    )}
                    <button
                      onClick={() => save(i, s)}
                      disabled={savedKeys.has(i)}
                      className={[
                        "mt-1 rounded border px-2 py-1 font-mono text-[10px] transition",
                        savedKeys.has(i)
                          ? "border-teal/40 text-teal"
                          : "border-ink-600 text-paper-200/85 hover:border-rose/50 hover:text-rose",
                      ].join(" ")}
                    >
                      {savedKeys.has(i) ? "appended ✓" : "+ append"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!loading && suppliers.length === 0 && itemName && (
        <p className="mt-4 font-mono text-xs text-paper-200/85">No suppliers found.</p>
      )}
      {backend && suppliers.length > 0 && (
        <p className="mt-3 font-mono text-[10px] text-paper-200/80">
          via {backend === "web_search" ? "web search" : "live AI search"}
        </p>
      )}
    </div>
  );
}