import type {
  AdminHistoryOwner,
  AiSettings,
  AuthUser,
  EmailDraftUpdate,
  HistoryItem,
  Job,
  LineItemEdit,
  QuotaStatus,
  SavedSupplier,
  SupplierDraft,
  SupplierImportResult,
  SupplierMode,
  VSmartBid,
  VSmartAiAnalysisResult,
  VSmartCase,
  VSmartCatalogDraftRecord,
  VSmartCatalogMatch,
  VSmartCatalogRecord,
  VSmartDocumentParseResult,
} from "./types";

const BASE = "/api";

export type AssistantMessage = { role: "user" | "assistant"; text: string };

/**
 * fetch wrapper that includes cookies and turns a 401 into a typed error so the
 * app can drop back to the login screen.
 */
async function request(
  input: string,
  init: RequestInit = {},
  throwOnUnauthorized = true,
): Promise<Response> {
  const res = await fetch(input, { credentials: "include", ...init });
  if (res.status === 401 && throwOnUnauthorized) {
    throw new AuthError("Not authenticated");
  }
  return res;
}

async function vsmartJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await request(`${BASE}${path}`, init);
  if (!res.ok) {
    const raw = await res.text();
    let detail: unknown = raw;
    try {
      const parsed = JSON.parse(raw) as { detail?: unknown };
      detail = parsed.detail ?? raw;
      if (typeof detail !== "string") {
        const message = typeof detail === "object" && detail !== null
          ? (detail as Record<string, unknown>).message
          : undefined;
        detail = typeof message === "string" ? message : JSON.stringify(detail);
      }
    } catch {
      // Plain-text error body.
    }
    throw new Error(typeof detail === "string" && detail ? detail : `V-SMART request failed (${res.status})`);
  }
  return (await res.json()) as T;
}

export async function sendAssistantChat(messages: AssistantMessage[], signal: AbortSignal): Promise<string> {
  const result = await vsmartJson<{ reply: string }>("/assistant/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages }),
    signal,
  });
  if (typeof result.reply !== "string" || !result.reply.trim()) {
    throw new Error("Gemini returned an invalid response. Please try again.");
  }
  return result.reply;
}

export async function listVSmartCases(): Promise<VSmartCase[]> {
  const result = await vsmartJson<{ cases: VSmartCase[] }>("/vsmart/cases");
  return result.cases;
}

export function parseVSmartDocuments(files: File[]): Promise<VSmartDocumentParseResult> {
  const form = new FormData();
  for (const file of files) form.append("files", file, file.name);
  return vsmartJson<VSmartDocumentParseResult>("/vsmart/parse-documents", {
    method: "POST",
    body: form,
  });
}

export function analyzeVSmartDocuments(
  files: File[],
  confirmedExternalAi: boolean,
): Promise<VSmartAiAnalysisResult> {
  const form = new FormData();
  for (const file of files) form.append("files", file, file.name);
  form.append("confirmed_external_ai", String(confirmedExternalAi));
  return vsmartJson<VSmartAiAnalysisResult>("/vsmart/analyze-documents", {
    method: "POST",
    body: form,
  });
}

export function listVSmartCatalog(): Promise<VSmartCatalogRecord[]> {
  return vsmartJson<{ records: VSmartCatalogRecord[] }>("/vsmart/catalog")
    .then((result) => result.records);
}

export function previewVSmartCatalogImport(
  files: File[],
  confirmedExternalAi: boolean,
): Promise<{
  files: Array<{ filename: string; status: string; record_count: number; message?: string }>;
  records: VSmartCatalogDraftRecord[];
  warnings: string[];
  provider: string | null;
}> {
  const form = new FormData();
  for (const file of files) form.append("files", file, file.name);
  form.append("confirmed_external_ai", String(confirmedExternalAi));
  return vsmartJson<{
    files: Array<{ filename: string; status: string; record_count: number; message?: string }>;
    records: VSmartCatalogDraftRecord[];
    warnings: string[];
    provider: string | null;
  }>("/vsmart/catalog/preview", { method: "POST", body: form });
}

export function saveVSmartCatalogImport(
  files: File[],
  records: VSmartCatalogDraftRecord[],
): Promise<{
  records: VSmartCatalogRecord[];
  added: number;
  skipped_duplicates: number;
}> {
  const form = new FormData();
  for (const file of files) form.append("files", file, file.name);
  form.append("records_json", JSON.stringify(records));
  return vsmartJson<{
    records: VSmartCatalogRecord[];
    added: number;
    skipped_duplicates: number;
  }>("/vsmart/catalog", { method: "POST", body: form });
}

export function findVSmartCatalogMatches(
  category: string,
  specifications: Record<string, string>,
): Promise<{ matches: VSmartCatalogMatch[] }> {
  return vsmartJson<{ matches: VSmartCatalogMatch[] }>("/vsmart/catalog/matches", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ category, specifications }),
  });
}

export function deleteVSmartCatalogRecord(id: string): Promise<{ deleted: boolean }> {
  return vsmartJson<{ deleted: boolean }>(`/vsmart/catalog/${id}`, { method: "DELETE" });
}

export function createVSmartCase(
  payload: { title?: string; inputs?: Record<string, string | boolean> } = {},
): Promise<VSmartCase> {
  return vsmartJson<VSmartCase>("/vsmart/cases", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function updateVSmartCase(
  id: string,
  payload: {
    title?: string;
    inputs?: Record<string, string | boolean>;
    rfq_text?: string;
    bids?: VSmartBid[];
    weights?: Record<string, number>;
  },
): Promise<VSmartCase> {
  return vsmartJson<VSmartCase>(`/vsmart/cases/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function validateVSmartCase(id: string): Promise<{
  case: VSmartCase;
  status: string;
  issues: string[];
  standards_status: string;
}> {
  return vsmartJson(`/vsmart/cases/${id}/validate`, { method: "POST" });
}

export function reviewVSmartRfq(
  id: string,
  reviewed: boolean,
  note: string,
): Promise<VSmartCase> {
  return vsmartJson<VSmartCase>(`/vsmart/cases/${id}/rfq-review`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reviewed, note }),
  });
}

export function discoverVSmartSuppliers(
  id: string,
  query: string,
): Promise<{ case: VSmartCase; results: VSmartCase["suppliers"]; backend: string }> {
  return vsmartJson(`/vsmart/cases/${id}/discover`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, confirmed_external_search: true }),
  });
}

export function reviewVSmartSupplier(
  id: string,
  index: number,
  verificationStatus: "verified" | "rejected",
  note: string,
): Promise<VSmartCase> {
  return vsmartJson<VSmartCase>(`/vsmart/cases/${id}/suppliers/${index}/review`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ verification_status: verificationStatus, note }),
  });
}

export function uploadVSmartQuote(id: string, file: File): Promise<VSmartCase> {
  const form = new FormData();
  form.append("file", file, file.name);
  return vsmartJson<VSmartCase>(`/vsmart/cases/${id}/quotes`, {
    method: "POST",
    body: form,
  });
}

export function extractVSmartQuote(id: string, quoteId: string): Promise<VSmartCase> {
  return vsmartJson<VSmartCase>(`/vsmart/cases/${id}/quotes/${quoteId}/extract`, {
    method: "POST",
  });
}

export function reviewVSmartQuote(
  id: string,
  quoteId: string,
  fields: Record<string, string | number | boolean | null>,
  reviewed: boolean,
): Promise<VSmartCase> {
  return vsmartJson<VSmartCase>(`/vsmart/cases/${id}/quotes/${quoteId}/review`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fields, reviewed }),
  });
}

export function evaluateVSmartCase(
  id: string,
  weights: Record<string, number>,
): Promise<VSmartCase> {
  return vsmartJson<VSmartCase>(`/vsmart/cases/${id}/evaluate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ weights }),
  });
}

export function reviewVSmartRecommendation(
  id: string,
  outcome: "endorsed" | "not_endorsed" | "deferred",
  rationale: string,
): Promise<VSmartCase> {
  return vsmartJson<VSmartCase>(`/vsmart/cases/${id}/recommendation-review`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ outcome, rationale }),
  });
}
/** Thrown when the session is missing or expired (HTTP 401). */
export class AuthError extends Error {}

/** Options that control how the backend processes an uploaded job. */
export interface CreateJobOptions {
  model?: string;
  includeImages?: boolean;
  pattern?: string;
  skipFiles?: string[];
}

/** Upload the given files as a folder and start a new processing job. */
export async function createJob(files: File[], opts: CreateJobOptions = {}): Promise<Job> {
  const form = new FormData();
  for (const file of files) {
    form.append("files", file, file.name);
  }
  if (opts.model) form.append("model", opts.model);
  form.append("include_images", String(opts.includeImages ?? true));
  form.append("pattern", opts.pattern ?? "*");
  if (opts.skipFiles && opts.skipFiles.length) {
    form.append("skip_files", opts.skipFiles.join("\n"));
  }

  const res = await request(`${BASE}/jobs`, { method: "POST", body: form });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Upload failed (${res.status}): ${detail}`);
  }
  return (await res.json()) as Job;
}

/** Fetch the latest status and results for a job by id. */
export async function getJob(id: string): Promise<Job> {
  const res = await request(`${BASE}/jobs/${id}`);
  if (!res.ok) {
    throw historyRequestError(res, "fetch job");
  }
  return (await res.json()) as Job;
}

export async function retryInterruptedJob(id: string): Promise<Job> {
  const res = await request(`${BASE}/jobs/${id}/retry`, { method: "POST" });
  if (!res.ok) {
    const raw = await res.text();
    let detail = raw;
    try {
      detail = JSON.parse(raw).detail || raw;
    } catch {
      // Plain-text error body.
    }
    throw new Error(detail || `Could not retry the run (${res.status})`);
  }
  return (await res.json()) as Job;
}

/** Create a blank draft or generate a suggestion from the current JobList run. */
export async function generateEmailDraft(
  id: string,
  regenerate = false,
  mode: "scratch" | "pipeline" = "scratch",
): Promise<Job> {
  const res = await request(`${BASE}/jobs/${id}/email-draft/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ regenerate, mode }),
  });
  if (!res.ok) {
    const raw = await res.text();
    let detail = raw;
    try {
      detail = JSON.parse(raw).detail || raw;
    } catch {
      // Plain-text error body.
    }
    throw new Error(detail || `Failed to generate email draft (${res.status})`);
  }
  return (await res.json()) as Job;
}

/** Upload optional attachments to an email draft without sending them. */
export async function uploadEmailAttachments(id: string, files: File[]): Promise<Job> {
  const form = new FormData();
  files.forEach((file) => form.append("files", file));
  const res = await request(`${BASE}/jobs/${id}/email-draft/attachments`, {
    method: "POST",
    body: form,
  });
  if (!res.ok) {
    const raw = await res.text();
    let detail = raw;
    try {
      detail = JSON.parse(raw).detail || raw;
    } catch {
      // Plain-text error body.
    }
    throw new Error(detail || `Failed to upload email attachments (${res.status})`);
  }
  return (await res.json()) as Job;
}

/** Save user-edited email draft fields and attachment selections. */
export async function saveEmailDraft(id: string, draft: EmailDraftUpdate): Promise<Job> {
  const res = await request(`${BASE}/jobs/${id}/email-draft`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(draft),
  });
  if (!res.ok) {
    const raw = await res.text();
    let detail = raw;
    try {
      detail = JSON.parse(raw).detail || raw;
    } catch {
      // Plain-text error body.
    }
    throw new Error(detail || `Failed to save email draft (${res.status})`);
  }
  return (await res.json()) as Job;
}

/** Build the download URL for one available email attachment. */
export function emailAttachmentUrl(id: string, attachmentId: string): string {
  return `${BASE}/jobs/${encodeURIComponent(id)}/email-draft/attachments/file?attachment_id=${encodeURIComponent(attachmentId)}`;
}

/** Download currently selected email attachments as a ZIP package. */
export async function downloadEmailAttachments(
  id: string,
  selectedAttachments: string[],
): Promise<void> {
  const res = await request(`${BASE}/jobs/${id}/email-draft/attachments/download`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ selected_attachments: selectedAttachments }),
  });
  if (!res.ok) {
    const raw = await res.text();
    let detail = raw;
    try {
      detail = JSON.parse(raw).detail || raw;
    } catch {
      // Plain-text error body.
    }
    throw new Error(detail || `Failed to download attachments (${res.status})`);
  }

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `rfq_email_attachments_${id}.zip`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Package standalone email-composer files without storing them on the server. */
export async function packageComposerAttachments(files: File[]): Promise<void> {
  const form = new FormData();
  for (const file of files) form.append("files", file, file.name);
  const res = await request(`${BASE}/email-composer/attachments/package`, {
    method: "POST",
    body: form,
  });
  if (!res.ok) {
    const raw = await res.text();
    let detail = raw;
    try {
      detail = JSON.parse(raw).detail || raw;
    } catch {
      // Plain-text error body.
    }
    throw new Error(detail || `Failed to package attachments (${res.status})`);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "rfq_attachments.zip";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Parse uploaded tender documents for their client delivery address. */
export async function parseComposerDeliveryAddress(files: File[]): Promise<string | null> {
  const form = new FormData();
  for (const file of files) form.append("files", file, file.name);
  const res = await request(`${BASE}/email-composer/parse-delivery-address`, {
    method: "POST",
    body: form,
  });
  if (!res.ok) {
    const raw = await res.text();
    let detail = raw;
    try {
      detail = JSON.parse(raw).detail || raw;
    } catch {
      // Plain-text error body.
    }
    throw new Error(detail || `Could not parse tender delivery address (${res.status})`);
  }
  const data = (await res.json()) as { delivery_address?: string | null };
  return data.delivery_address?.trim() || null;
}

/** Append files to a finished job and reprocess only the new ones. */
export async function addJobFiles(id: string, files: File[]): Promise<Job> {
  const form = new FormData();
  for (const file of files) {
    form.append("files", file, file.name);
  }
  const res = await request(`${BASE}/jobs/${id}/files`, { method: "POST", body: form });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Failed to add files (${res.status}): ${detail}`);
  }
  return (await res.json()) as Job;
}

/** Manually edit one line item and rebuild the run's outputs. */
export async function updateJobItem(
  id: string,
  index: number,
  draft: LineItemEdit,
): Promise<Job> {
  const res = await request(`${BASE}/jobs/${id}/items/${index}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(draft),
  });
  if (!res.ok) {
    const raw = await res.text();
    let detail = raw;
    try {
      const parsed = JSON.parse(raw) as { detail?: string };
      detail = parsed.detail || raw;
    } catch {
      // Plain-text error body.
    }
    throw new Error(detail || `Failed to update item (${res.status})`);
  }
  return (await res.json()) as Job;
}

/** Delete one line item and rebuild the run's outputs. */
export async function deleteJobItem(id: string, index: number): Promise<Job> {
  const res = await request(`${BASE}/jobs/${id}/items/${index}`, {
    method: "DELETE",
  });
  if (!res.ok) {
    const raw = await res.text();
    let detail = raw;
    try {
      const parsed = JSON.parse(raw) as { detail?: string };
      detail = parsed.detail || raw;
    } catch {
      // Plain-text error body.
    }
    throw new Error(detail || `Failed to delete item (${res.status})`);
  }
  return (await res.json()) as Job;
}

/** Build the download URL for a finished job's specification sheet. */
export function downloadUrl(id: string): string {
  return `${BASE}/jobs/${id}/download`;
}

/** Build the download URL for one historical version snapshot (zip). */
export function downloadVersionUrl(id: string, version: number): string {
  return `${BASE}/jobs/${id}/versions/${version}/download`;
}

/** Start supplier search for a finished job. `mode="all"` batches every product
 *  into one search; ``mode="per_item"` runs one search per line item. */
export async function findSuppliers(id: string, mode: SupplierMode = "all"): Promise<Job> {
  const res = await request(`${BASE}/jobs/${id}/suppliers?mode=${mode}`, { method: "POST" });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Failed to start supplier search (${res.status}): ${detail}`);
  }
  return (await res.json()) as Job;
}

/** Build the CSV export URL for a job's supplier shortlists. */
export function suppliersCsvUrl(id: string): string {
  return `${BASE}/jobs/${id}/suppliers/download.csv`;
}

/** Find suppliers for a single item given only its name. */
export async function searchSuppliersByName(
  name: string,
  description: string = "",
): Promise<{ item_name: string; suppliers: import("./types").Supplier[]; backend: string | null }> {
  const res = await request(`${BASE}/suppliers/search`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, description }),
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(detail || `Supplier search failed (${res.status})`);
  }
  return (await res.json()) as { item_name: string; suppliers: import("./types").Supplier[]; backend: string | null };
}

/** Fetch the Google-Search grounding quota state for the header. */
export async function getQuotaStatus(): Promise<QuotaStatus> {
  const res = await request(`${BASE}/quota`);
  if (!res.ok) {
    throw new Error(`Failed to load quota status (${res.status})`);
  }
  return (await res.json()) as QuotaStatus;
}

function historyRequestError(response: Response, action: string): Error {
  return new Error(response.status === 503
    ? "History storage failed. Check server logs and available storage before retrying."
    : `Failed to ${action} (${response.status})`);
}

/** Fetch the saved history of finished ITB runs (newest first). */
export async function listHistory(): Promise<HistoryItem[]> {
  const res = await request(`${BASE}/history`);
  if (!res.ok) {
    throw historyRequestError(res, "load history");
  }
  const data = (await res.json()) as { jobs: HistoryItem[] };
  return data.jobs ?? [];
}

/** Delete a saved history entry and its stored workspace. */
export async function deleteHistory(id: string): Promise<void> {
  const res = await request(`${BASE}/history/${id}`, { method: "DELETE" });
  if (!res.ok) {
    throw historyRequestError(res, "delete history entry");
  }
}

/** Rename a saved history entry; returns the updated entry. */
export async function renameHistory(id: string, title: string): Promise<HistoryItem> {
  const res = await request(`${BASE}/history/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title }),
  });
  if (!res.ok) {
    throw historyRequestError(res, "rename history entry");
  }
  return (await res.json()) as HistoryItem;
}

/** Every user's saved runs, grouped by owner (admin only). */
export async function listAllHistory(): Promise<AdminHistoryOwner[]> {
  const res = await request(`${BASE}/admin/history`);
  if (!res.ok) {
    throw historyRequestError(res, "load user history");
  }
  const data = (await res.json()) as { owners: AdminHistoryOwner[] };
  return data.owners ?? [];
}

/* ---------------------------------------------------------- supplier list */

/** Fetch the unified master supplier directory. */
export async function listSuppliers(): Promise<SavedSupplier[]> {
  const res = await request(`${BASE}/suppliers`);
  if (!res.ok) {
    throw new Error(`Failed to load suppliers (${res.status})`);
  }
  const data = (await res.json()) as { suppliers: SavedSupplier[] };
  return data.suppliers ?? [];
}

/** Add one supplier to the master list. */
export async function createSupplier(draft: SupplierDraft): Promise<SavedSupplier> {
  const res = await request(`${BASE}/suppliers`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(draft),
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Failed to add supplier (${res.status}): ${detail}`);
  }
  return (await res.json()) as SavedSupplier;
}

/** Update one supplier in the master list. */
export async function updateSupplier(id: string, draft: Partial<SupplierDraft>): Promise<SavedSupplier> {
  const res = await request(`${BASE}/suppliers/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(draft),
  });
  if (!res.ok) {
    throw new Error(`Failed to update supplier (${res.status})`);
  }
  return (await res.json()) as SavedSupplier;
}

/** Remove one supplier from the master list. */
export async function deleteSupplier(id: string): Promise<void> {
  const res = await request(`${BASE}/suppliers/${id}`, { method: "DELETE" });
  if (!res.ok) {
    throw new Error(`Failed to delete supplier (${res.status})`);
  }
}

/** Bulk-add suppliers (e.g. a run's shortlist) to the master list. */
export async function importSuppliers(drafts: SupplierDraft[]): Promise<SupplierImportResult> {
  const res = await request(`${BASE}/suppliers/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ suppliers: drafts }),
  });
  if (!res.ok) {
    throw new Error(`Failed to import suppliers (${res.status})`);
  }
  return (await res.json()) as SupplierImportResult;
}

/** Parse uploaded documents into supplier rows for review before import. */
export async function parseSupplierFiles(files: File[]): Promise<SupplierDraft[]> {
  const form = new FormData();
  for (const file of files) {
    form.append("files", file, file.name);
  }
  const res = await request(`${BASE}/suppliers/parse`, { method: "POST", body: form });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Failed to parse supplier files (${res.status}): ${detail}`);
  }
  const data = (await res.json()) as { suppliers: SupplierDraft[] };
  return data.suppliers ?? [];
}

/* --------------------------------------------------------------- auth */

export type AuthSession = { user: AuthUser; expires_at: number };

/** Sign in with a username/password; sets the session cookie on success. */
export async function login(username: string, password: string): Promise<AuthSession> {
  const res = await request(
    `${BASE}/auth/login`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
      signal: AbortSignal.timeout(10000),
    },
    false,
  );
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(detail || `Login failed (${res.status})`);
  }
  return (await res.json()) as AuthSession;
}

export async function register(username: string, password: string, confirmPassword: string): Promise<void> {
  const res = await request(`${BASE}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password, confirm_password: confirmPassword }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const data = await res.json() as { detail?: string };
    throw new Error(typeof data.detail === "string" ? data.detail : `Registration failed (${res.status})`);
  }
}

/** Clear the session cookie. */
export async function logout(): Promise<void> {
  const res = await request(`${BASE}/auth/logout`, { method: "POST", signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Sign-out failed (${res.status})`);
}

/** Return the current user, or null when not signed in. */
export async function getCurrentUser(): Promise<AuthSession | null> {
  try {
    // Fail fast: a stalled backend must not leave the app on "checking session".
    const signal = AbortSignal.timeout(8000);
    const res = await request(`${BASE}/auth/me`, { signal });
    if (!res.ok) return null;
    return (await res.json()) as AuthSession;
  } catch {
    return null;
  }
}

/** Whether any account exists yet (drives first-run hints on the login screen). */
export async function getAuthStatus(): Promise<{ has_users: boolean }> {
  try {
    const res = await request(`${BASE}/auth/status`);
    if (!res.ok) return { has_users: true };
    return (await res.json()) as { has_users: boolean };
  } catch {
    return { has_users: true };
  }
}

/** List all accounts (admin only). */
export async function listUsers(): Promise<AuthUser[]> {
  const res = await request(`${BASE}/users`);
  if (!res.ok) {
    throw new Error(`Failed to load users (${res.status})`);
  }
  const data = (await res.json()) as { users: AuthUser[] };
  return data.users ?? [];
}

/** Create a new account (admin only). */
export async function createUser(input: {
  username: string;
  password: string;
  display_name?: string;
  role?: string;
}): Promise<AuthUser> {
  const res = await request(`${BASE}/users`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(detail || `Failed to create user (${res.status})`);
  }
  return (await res.json()) as AuthUser;
}

/** Reset a user's password (admin only). */
export async function setUserPassword(id: string, password: string): Promise<AuthUser> {
  const res = await request(`${BASE}/users/${id}/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(detail || `Failed to set password (${res.status})`);
  }
  return (await res.json()) as AuthUser;
}

/** Delete an account (admin only). */
export async function deleteUser(id: string): Promise<void> {
  const res = await request(`${BASE}/users/${id}`, { method: "DELETE" });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(detail || `Failed to delete user (${res.status})`);
  }
}

/* ----------------------------------------------------------- AI settings */

/** Fetch the caller's AI settings (key is returned masked only). */
export async function getAiSettings(): Promise<AiSettings> {
  const res = await request(`${BASE}/settings/ai`);
  if (!res.ok) {
    throw new Error(`Failed to load settings (${res.status})`);
  }
  return (await res.json()) as AiSettings;
}

/** Save the caller's AI provider/key/model; clears the key when requested. */
export async function updateAiSettings(input: {
  provider?: string;
  supplierSearchProvider?: boolean;
  apiKey?: string;
  clearKey?: boolean;
  model?: string | null;
}): Promise<AiSettings> {
  const body: Record<string, unknown> = {};
  if (input.provider !== undefined) body.provider = input.provider;
  if (input.supplierSearchProvider !== undefined) body.supplier_search_provider = input.supplierSearchProvider;
  if (input.apiKey !== undefined) body.api_key = input.apiKey;
  if (input.clearKey) body.clear_key = true;
  if (input.model !== undefined) body.model = input.model;
  const res = await request(`${BASE}/settings/ai`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(detail || `Failed to save settings (${res.status})`);
  }
  return (await res.json()) as AiSettings;
}
