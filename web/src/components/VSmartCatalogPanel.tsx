import { useEffect, useRef, useState } from "react";
import {
  deleteVSmartCatalogRecord,
  findVSmartCatalogMatches,
  listVSmartCatalog,
  previewVSmartCatalogImport,
  saveVSmartCatalogImport,
} from "../api";
import type {
  VSmartCatalogDraftRecord,
  VSmartCatalogMatch,
  VSmartCatalogRecord,
} from "../types";

type Props = {
  canUseAi: boolean;
  aiProviderLabel: string;
  isAdmin: boolean;
  onUseCandidate: (
    record: VSmartCatalogRecord,
    requiredSpecifications: Record<string, string>,
  ) => void;
};

const spreadsheetExtensions = new Set([".csv", ".xlsx", ".xlsm"]);

function displayKey(key: string): string {
  return key.replace(/_/g, " ");
}

function visibleSpecifications(specifications: Record<string, string>): Array<[string, string]> {
  return Object.entries(specifications).filter(([key]) => (
    !/(^|_)(brand|manufacturer|model|vendor|part_number)(_|$)/i.test(key)
  ));
}

function isDocument(file: File): boolean {
  const extension = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
  return !spreadsheetExtensions.has(extension);
}

export default function VSmartCatalogPanel({
  canUseAi,
  aiProviderLabel,
  isAdmin,
  onUseCandidate,
}: Props) {
  const [categoryQuery, setCategoryQuery] = useState("Valve");
  const [queryFields, setQueryFields] = useState({
    size: "",
    pressure_class: "",
    end_connection: "",
    body_material: "",
    trim: "",
    design_standard: "",
  });
  const [records, setRecords] = useState<VSmartCatalogRecord[]>([]);
  const [matches, setMatches] = useState<VSmartCatalogMatch[] | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [drafts, setDrafts] = useState<VSmartCatalogDraftRecord[]>([]);
  const [fileResults, setFileResults] = useState<Array<{
    filename: string;
    status: string;
    record_count: number;
    message?: string;
  }>>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [externalConsent, setExternalConsent] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [catalogLoadError, setCatalogLoadError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [matchMessage, setMatchMessage] = useState("");
  const [comparisonReviewed, setComparisonReviewed] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const requiredSpecifications = Object.fromEntries(
    Object.entries(queryFields).filter(([, value]) => value.trim()),
  );
  const signature = JSON.stringify([categoryQuery, requiredSpecifications]);
  const signatureRef = useRef(signature);
  const documentSelected = files.some(isDocument);
  const eligibleDrafts = drafts.filter((record) => !record.duplicate_of);
  const visibleRequiredCount = Object.keys(requiredSpecifications).length;
  const datasheetCount = new Set(records.map((record) => record.source_file_id)).size;

  const displayMatches = matches ?? [];

  async function refreshCatalog() {
    setLoading(true);
    try {
      setRecords(await listVSmartCatalog());
      setCatalogLoadError(false);
    } catch (reason) {
      setCatalogLoadError(true);
      setError(reason instanceof Error ? reason.message : "Could not load the shared catalog.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refreshCatalog();
  }, []);

  useEffect(() => {
    signatureRef.current = signature;
    setMatches(null);
    setMatchMessage("");
    setComparisonReviewed(false);
  }, [signature]);

  function resetImport() {
    setFiles([]);
    setDrafts([]);
    setFileResults([]);
    setWarnings([]);
    setExternalConsent(false);
    setError("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function updateDraft(index: number, patch: Partial<VSmartCatalogDraftRecord>) {
    setDrafts((current) => current.map((record, row) => (
      row === index ? { ...record, ...patch, duplicate_of: "" } : record
    )));
  }

  function updateSpecification(index: number, key: string, value: string) {
    setDrafts((current) => current.map((record, row) => {
      if (row !== index) return record;
      const evidence = { ...record.evidence };
      delete evidence[key];
      return {
        ...record,
        duplicate_of: "",
        evidence,
        specifications: { ...record.specifications, [key]: value },
      };
    }));
  }

  function removeSpecification(index: number, key: string) {
    setDrafts((current) => current.map((record, row) => {
      if (row !== index) return record;
      const specifications = { ...record.specifications };
      const evidence = { ...record.evidence };
      delete specifications[key];
      delete evidence[key];
      return { ...record, duplicate_of: "", evidence, specifications };
    }));
  }

  async function previewImport() {
    if (!files.length) {
      setError("Choose at least one source file.");
      return;
    }
    if (documentSelected && !externalConsent) {
      setError("Confirm external AI processing before previewing document or image files.");
      return;
    }
    if (documentSelected && !canUseAi) {
      setError("Add a personal AI provider key in Settings before importing document or image files.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    setDrafts([]);
    setMatches(null);
    try {
      const result = await previewVSmartCatalogImport(files, documentSelected && externalConsent);
      setDrafts(result.records);
      setFileResults(result.files);
      setWarnings(result.warnings);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not preview the catalog files.");
    } finally {
      setBusy(false);
    }
  }

  async function saveImport() {
    const selected = eligibleDrafts.filter((record) => (
      record.item_name.trim() && Object.values(record.specifications).some((value) => value.trim())
    ));
    if (!selected.length) {
      setError("Keep at least one named record with a specification before saving.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await saveVSmartCatalogImport(files, selected);
      resetImport();
      setMatches(null);
      await refreshCatalog();
      setNotice(
        `✅ Datasheet successfully saved to memory. Added ${result.added} record(s); skipped ${result.skipped_duplicates} exact duplicate(s).`,
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save the catalog records.");
    } finally {
      setBusy(false);
    }
  }

  async function searchMatches() {
    if (!visibleRequiredCount) {
      setMatchMessage("Enter one or more source specifications before searching.");
      return;
    }
    if (!categoryQuery.trim()) {
      setMatchMessage("Enter an equipment category before searching.");
      return;
    }
    setSearching(true);
    setError("");
    setMatchMessage("");
    setComparisonReviewed(false);
    try {
      const result = await findVSmartCatalogMatches(categoryQuery, requiredSpecifications);
      if (signatureRef.current !== signature) return;
      setMatches(result.matches);
      if (!result.matches.length) {
        setMatchMessage("No valve records matched the category. Add reviewed source sheets to the shared catalog first.");
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not compare catalog records.");
    } finally {
      setSearching(false);
    }
  }

  async function removeRecord(id: string) {
    if (!window.confirm("Remove this shared catalog record? Its source file is removed only when no other records use it.")) {
      return;
    }
    setError("");
    try {
      await deleteVSmartCatalogRecord(id);
      setRecords((current) => current.filter((record) => record.id !== id));
      setMatches(null);
      setNotice("Catalog record removed.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not remove the catalog record.");
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-lg border px-3 py-2 font-mono text-[9px] ${
          catalogLoadError
            ? "border-rose/30 bg-rose/5 text-rose-200"
            : "border-emerald-400/25 bg-emerald-400/5 text-emerald-200"
        }`}>
          {loading
            ? "Loading datasheet memory…"
            : catalogLoadError
              ? "Memory status unavailable"
              : `💾 ${datasheetCount} Active Datasheets`}
        </span>
        <button
          type="button"
          className="rounded-lg bg-maroon px-3 py-2.5 font-mono text-[10px] font-semibold text-paper-50 transition hover:bg-maroon-light"
          onClick={() => {
            setError("");
            setIsOpen(true);
          }}
        >
          + Add Datasheet
        </button>
      </div>

      {isOpen && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/75 p-4" role="presentation">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="vsmart-catalog-title"
            className="max-h-[92vh] w-full max-w-5xl overflow-y-auto rounded-2xl border border-ink-700 bg-ink-900 p-5 shadow-2xl"
          >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-wide text-rose/80">Shared equipment data</p>
          <h3 id="vsmart-catalog-title" className="mt-1 font-mono text-lg font-semibold text-paper-50">Add specification sheet</h3>
          <p className="mt-1 font-sans text-xs text-paper-200/65">
            Spreadsheet rows are parsed locally. Source files are retained and visible to signed-in users.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            role="status"
            className={`rounded-lg border px-3 py-2 font-mono text-[9px] ${
              catalogLoadError
                ? "border-rose/30 bg-rose/5 text-rose-200"
                : "border-emerald-400/25 bg-emerald-400/5 text-emerald-200"
            }`}
          >
            💾 System Memory Status: {loading ? "Loading…" : catalogLoadError ? "Unavailable" : `${datasheetCount} Active Datasheets Loaded`}
          </span>
          <button
            type="button"
            className="rounded border border-ink-700 px-3 py-1.5 font-mono text-[10px] text-paper-100"
            disabled={busy}
            onClick={() => setIsOpen(false)}
          >
            CLOSE
          </button>
        </div>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="sm:col-span-2 lg:col-span-1">
          <span className="mb-1 block font-mono text-[9px] uppercase tracking-wide text-paper-200/60">Equipment category</span>
          <input
            className="w-full rounded-lg border border-ink-700 bg-ink-950/70 px-3 py-2 font-sans text-xs text-paper-50"
            value={categoryQuery}
            onChange={(event) => setCategoryQuery(event.target.value)}
            placeholder="Valve"
          />
        </label>
        {([
          ["size", "Size / NPS"],
          ["pressure_class", "Pressure class"],
          ["end_connection", "End connection"],
          ["body_material", "Body material"],
          ["trim", "Trim"],
          ["design_standard", "Design standard"],
        ] as const).map(([key, label]) => (
          <label key={key}>
            <span className="mb-1 block font-mono text-[9px] uppercase tracking-wide text-paper-200/60">{label}</span>
            <input
              className="w-full rounded-lg border border-ink-700 bg-ink-950/70 px-3 py-2 font-sans text-xs text-paper-50 placeholder:text-paper-200/35"
              value={queryFields[key]}
              onChange={(event) => setQueryFields((current) => ({ ...current, [key]: event.target.value }))}
              placeholder="Optional"
            />
          </label>
        ))}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          className="rounded-lg bg-maroon px-4 py-2.5 font-mono text-[10px] font-semibold text-paper-50 transition hover:bg-maroon-light disabled:opacity-50"
          disabled={searching || loading || records.length === 0 || !visibleRequiredCount}
          onClick={() => void searchMatches()}
        >
          {searching ? "COMPARING…" : "FIND SPEC CANDIDATES"}
        </button>
        <span className="font-sans text-xs text-paper-200/60">
          Compare only fields entered here. Add a datasheet below to grow the shared catalog.
        </span>
      </div>

      {matchMessage && <p className="mt-3 font-sans text-xs text-paper-200/75">{matchMessage}</p>}
      {displayMatches.length > 0 && (
        <div className="mt-4 space-y-3">
          {displayMatches.some((match) => match.exact_match) && (
            <label className="flex items-start gap-2 rounded-lg border border-amber-300/20 bg-amber-300/5 p-3 font-sans text-xs text-amber-100/90">
              <input
                type="checkbox"
                checked={comparisonReviewed}
                onChange={(event) => setComparisonReviewed(event.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[var(--color-teal)]"
              />
              <span>
                I reviewed the exact field comparison. This candidate is unverified and is not an engineering-approved equivalent.
              </span>
            </label>
          )}
          {displayMatches.map((match) => {
            const specs = visibleSpecifications(match.candidate.specifications);
            return (
              <article key={match.candidate.id} className="rounded-lg border border-ink-700 bg-ink-900/70 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-mono text-xs font-semibold text-paper-50">
                      Valve catalog candidate
                    </p>
                    <p className="mt-1 font-sans text-xs text-paper-200/70">
                      {match.exact_match
                        ? "All submitted fields match catalog values · unverified"
                        : `${match.matched_fields.length}/${match.requested_field_count} submitted fields match · review differences`}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <a
                      className="font-mono text-[10px] text-rose underline underline-offset-2"
                      href={match.candidate.source_url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      OPEN SOURCE FILE
                    </a>
                    {match.exact_match && (
                      <button
                        type="button"
                        className="rounded border border-rose/50 px-2.5 py-1.5 font-mono text-[9px] text-paper-50 hover:bg-maroon/40 disabled:cursor-not-allowed disabled:opacity-40"
                        disabled={!comparisonReviewed}
                        onClick={() => onUseCandidate(match.candidate, requiredSpecifications)}
                      >
                        USE IN RFQ DRAFT
                      </button>
                    )}
                  </div>
                </div>
                {specs.length > 0 && (
                  <dl className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {specs.map(([key, value]) => (
                      <div key={key} className="rounded border border-ink-700/70 px-2.5 py-2">
                        <dt className="font-mono text-[9px] uppercase text-paper-200/50">{displayKey(key)}</dt>
                        <dd className="mt-1 break-words font-sans text-xs text-paper-100">{value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                {match.matched_fields.some((key) => match.candidate.evidence[key]) && (
                  <details className="mt-3">
                    <summary className="cursor-pointer font-mono text-[9px] text-paper-200/55">
                      View evidence for matching fields
                    </summary>
                    <div className="mt-2 space-y-1">
                      {match.matched_fields.map((key) => match.candidate.evidence[key] && (
                        <p key={key} className="font-sans text-[10px] text-paper-200/60">
                          {displayKey(key)}: {match.candidate.evidence[key]}
                        </p>
                      ))}
                    </div>
                  </details>
                )}
                {match.missing_fields.length > 0 && (
                  <p className="mt-2 font-mono text-[10px] text-amber-200/85">
                    Missing catalog values: {match.missing_fields.map(displayKey).join(", ")}
                  </p>
                )}
                {match.different_fields.length > 0 && (
                  <div className="mt-2 space-y-1">
                    {match.different_fields.map((field) => (
                      <p key={field.field} className="font-mono text-[10px] text-amber-100/80">
                        {displayKey(field.field)} · requested: {field.requested} · catalog: {field.catalog_value}
                      </p>
                    ))}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {records.length > 0 && (
        <details className="mt-4 rounded-lg border border-ink-700/70 p-3">
          <summary className="cursor-pointer font-mono text-[10px] uppercase tracking-wide text-paper-200/75">
            Browse saved catalog records
          </summary>
          <div className="mt-3 space-y-2">
            {records.map((record) => (
              <div key={record.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-ink-700/60 px-3 py-2">
                <div>
                  <p className="font-mono text-xs text-paper-50">{record.category} · Unverified record</p>
                  <p className="mt-1 font-sans text-[10px] text-paper-200/60">
                    {visibleSpecifications(record.specifications).length} visible specification(s)
                  </p>
                  <details className="mt-2">
                    <summary className="cursor-pointer font-mono text-[9px] text-paper-200/55">VIEW SPECIFICATIONS</summary>
                    <dl className="mt-2 grid gap-2 sm:grid-cols-2">
                      {visibleSpecifications(record.specifications).map(([key, value]) => (
                        <div key={key} className="rounded border border-ink-700/60 px-2 py-1.5">
                          <dt className="font-mono text-[9px] uppercase text-paper-200/50">{displayKey(key)}</dt>
                          <dd className="mt-1 break-words font-sans text-[10px] text-paper-100">{value}</dd>
                        </div>
                      ))}
                    </dl>
                  </details>
                </div>
                <div className="flex items-center gap-3">
                  <a className="font-mono text-[9px] text-rose underline" href={record.source_url} target="_blank" rel="noreferrer">
                    OPEN SOURCE FILE
                  </a>
                  {isAdmin && (
                    <button
                      type="button"
                      className="font-mono text-[9px] text-rose/80 hover:text-rose"
                      onClick={() => void removeRecord(record.id)}
                    >
                      REMOVE
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </details>
      )}

      {notice && <p role="status" className="mt-3 font-sans text-xs text-emerald-300">{notice}</p>}
      {error && <p role="alert" className="mt-3 font-sans text-xs text-rose-200">{error}</p>}

      <section className="mt-6 border-t border-ink-700 pt-5">
        <h4 className="font-mono text-xs font-semibold uppercase tracking-wide text-paper-50">Add a datasheet to the shared catalog</h4>
            <label className="mt-4 block">
              <span className="mb-1.5 block font-mono text-[10px] uppercase tracking-wide text-paper-200/75">
                Select catalog or datasheet files
              </span>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".csv,.xlsx,.xlsm,.pdf,.doc,.docx,.rtf,.txt,.pptx,.png,.jpg,.jpeg"
                disabled={busy}
                className="block w-full rounded-lg border border-ink-700 bg-ink-950/70 p-3 font-sans text-xs text-paper-100 file:mr-3 file:rounded file:border-0 file:bg-maroon file:px-3 file:py-1.5 file:font-mono file:text-[10px] file:text-white"
                onChange={(event) => {
                  setFiles(Array.from(event.target.files ?? []));
                  setDrafts([]);
                  setFileResults([]);
                  setError("");
                }}
              />
            </label>
            <p className="mt-2 font-sans text-[11px] text-paper-200/55">
            Use a header row such as Category, Item Name, NPS, ASME Class, End Connection, Body Material, and Trim. Valve matching needs a category such as Ball Valve or Gate Valve.
            </p>
            {documentSelected && (
              <label className="mt-3 flex items-start gap-2 rounded-lg border border-amber-300/20 bg-amber-300/5 p-3 font-sans text-xs text-amber-100/90">
                <input
                  type="checkbox"
                  checked={externalConsent}
                  onChange={(event) => setExternalConsent(event.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[var(--color-teal)]"
                />
                <span>
                  I confirm these document/image files may be sent to {aiProviderLabel} for specification extraction.
                  {canUseAi ? "" : " A personal provider key is required; add one in Settings before continuing."}
                </span>
              </label>
            )}

            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                className="rounded-lg bg-maroon px-4 py-2.5 font-mono text-[10px] font-semibold text-white hover:bg-maroon-light disabled:opacity-50"
                disabled={busy || !files.length || (documentSelected && (!externalConsent || !canUseAi))}
                onClick={() => void previewImport()}
              >
                {busy ? "PROCESSING…" : "PREVIEW IMPORT"}
              </button>
            </div>

            {fileResults.length > 0 && (
              <div className="mt-4 space-y-1 rounded-lg border border-ink-700 p-3">
                {fileResults.map((file) => (
                  <p key={file.filename} className="font-mono text-[10px] text-paper-200/75">
                    {file.filename} · {file.status} · {file.record_count} record(s)
                    {file.message ? ` · ${file.message}` : ""}
                  </p>
                ))}
              </div>
            )}
            {warnings.length > 0 && (
              <ul className="mt-3 list-disc space-y-1 pl-5 font-sans text-xs text-amber-200/85">
                {warnings.map((warning, index) => <li key={`${index}-${warning}`}>{warning}</li>)}
              </ul>
            )}
            {drafts.length > 0 && (
              <div className="mt-4 space-y-3">
                <p className="font-mono text-[10px] uppercase tracking-wide text-paper-200/70">
                  Review parsed rows · exact duplicates are excluded from save
                </p>
                {drafts.map((record, index) => (
                  <article key={`${record.source_file}-${record.source_row ?? index}-${index}`} className="rounded-xl border border-ink-700 bg-ink-950/45 p-3">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label>
                        <span className="mb-1 block font-mono text-[9px] uppercase text-paper-200/60">Category</span>
                        <input
                          className="w-full rounded border border-ink-700 bg-ink-950 px-2.5 py-2 font-sans text-xs text-paper-50"
                          value={record.category}
                          onChange={(event) => updateDraft(index, { category: event.target.value })}
                        />
                      </label>
                      <label>
                        <span className="mb-1 block font-mono text-[9px] uppercase text-paper-200/60">Item name / identifier</span>
                        <input
                          className="w-full rounded border border-ink-700 bg-ink-950 px-2.5 py-2 font-sans text-xs text-paper-50"
                          value={record.item_name}
                          onChange={(event) => updateDraft(index, { item_name: event.target.value })}
                        />
                      </label>
                    </div>
                    <p className="mt-2 font-mono text-[9px] text-paper-200/55">
                      Source: {record.source_file}
                      {record.source_sheet ? ` · ${record.source_sheet}` : ""}
                      {record.source_row ? ` · row ${record.source_row}` : ""}
                    </p>
                    {record.duplicate_of && (
                      <p className="mt-2 font-mono text-[10px] text-amber-200/90">
                        Exact duplicate detected ({record.duplicate_of}); this row will not be saved.
                      </p>
                    )}
                    <div className="mt-3 space-y-2">
                      {Object.entries(record.specifications).map(([key, value]) => (
                        <div key={key} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto]">
                          <span className="self-center break-words font-mono text-[10px] text-paper-200/65">{displayKey(key)}</span>
                          <input
                            className="w-full rounded border border-ink-700 bg-ink-950 px-2.5 py-1.5 font-sans text-xs text-paper-50"
                            value={value}
                            aria-label={`${key} value`}
                            onChange={(event) => updateSpecification(index, key, event.target.value)}
                          />
                          <button
                            type="button"
                            className="rounded border border-ink-700 px-2 font-mono text-[9px] text-paper-200/65 hover:text-rose-200"
                            onClick={() => removeSpecification(index, key)}
                          >
                            REMOVE
                          </button>
                        </div>
                      ))}
                    </div>
                    {Object.keys(record.evidence).length > 0 && (
                      <details className="mt-3">
                        <summary className="cursor-pointer font-mono text-[9px] text-paper-200/55">View source evidence</summary>
                        <div className="mt-2 space-y-1">
                          {Object.entries(record.evidence).map(([key, excerpt]) => (
                            <p key={key} className="font-sans text-[10px] text-paper-200/60">{displayKey(key)}: {excerpt}</p>
                          ))}
                        </div>
                      </details>
                    )}
                  </article>
                ))}
              </div>
            )}
        <div className="sticky bottom-0 mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-ink-700 bg-ink-900 py-4">
          <p className="font-sans text-xs text-paper-200/60">
            {drafts.length ? `${eligibleDrafts.length} reviewed record(s) ready to commit.` : "Preview and review parsed records before committing them."}
          </p>
          <button
            type="button"
            className="rounded-lg bg-emerald-700 px-5 py-3 font-mono text-[10px] font-semibold text-white transition hover:bg-emerald-600 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={busy || !files.length || eligibleDrafts.length === 0}
            onClick={() => void saveImport()}
          >
            {busy ? "SAVING…" : "COMMIT & SAVE TO MEMORY"}
          </button>
        </div>
      </section>
          </section>
        </div>
      )}
    </>
  );
}
