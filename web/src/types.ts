/** A single technical specification (parameter -> value) for an item. */
export interface SpecPair {
  parameter: string;
  value: string;
}

/** A purchasable line item extracted from the ITB. */
export interface LineItem {
  item_no?: string | null;
  item_name?: string | null;
  item_number?: string | null;
  description?: string | null;
  qty?: string | null;
  uom?: string | null;
  specs?: SpecPair[];
}

/** Manually editable text fields for one line item. */
export interface LineItemEdit {
  item_no: string;
  item_name: string;
  item_number: string;
  description: string;
  qty: string;
  uom: string;
}

/** A copy-ready request-for-quotation email generated for one line item. */
export interface RfqEmail {
  subject: string;
  body: string;
}

export interface EmailAttachmentOption {
  id: string;
  name: string;
  kind: "specification" | "source" | "uploaded";
}

export interface EmailDraftSummary {
  reference?: string;
  client?: string;
  title?: string;
  item_count?: number;
  specification_status?: string;
  supplier?: string;
  supplier_email?: string;
  specification_version?: string;
  submission_deadline?: string;
  quotation_deadline?: string;
  delivery_date?: string;
  delivery_address?: string;
  tender_dates?: string[];
  notes?: string[];
  generated_at?: string;
}

export interface EmailComposerLineItem {
  id: string;
  itemNo: string;
  description: string;
  reference: string;
  manufacturer: string;
  model: string;
  connectionType: string;
  pressureRating: string;
  temperatureRating: string;
  accessories: string;
  quantity: string;
  unit: string;
}

export interface EmailComposerRequirement {
  id: string;
  text: string;
  checked: boolean;
}

export interface EmailDraft {
  id: string;
  source_version_id: number | null;
  source_version_tag: string | null;
  created_at: string;
  updated_at: string;
  mode: "scratch" | "pipeline";
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  body: string;
  template_format?: "formal" | "custom";
  custom_template?: string;
  composer_line_items?: EmailComposerLineItem[];
  composer_requirements?: EmailComposerRequirement[];
  composer_excluded_supplier_ids?: string[];
  composer_file_delivery_address?: string;
  available_attachments: EmailAttachmentOption[];
  selected_attachments: string[];
  summary: EmailDraftSummary;
  edited: boolean;
}

export type EmailDraftUpdate = Pick<
  EmailDraft,
  "mode" | "to" | "cc" | "bcc" | "subject" | "body" | "selected_attachments"
> & {
  summary: EmailDraftSummary;
  template_format?: EmailDraft["template_format"];
  custom_template?: string;
  composer_line_items?: EmailComposerLineItem[];
  composer_requirements?: EmailComposerRequirement[];
  composer_excluded_supplier_ids?: string[];
  composer_file_delivery_address?: string;
};

/** One shortlisted supplier found via a live, grounded web search. */
export interface Supplier {
  company_name: string;
  website: string;
  email: string;
  contact: string;
  source: string;
}

/** Supplier shortlist state for one product (line item). */
export interface ProductSuppliers {
  item_no?: string | null;
  item_name?: string | null;
  status: "pending" | "searching" | "done" | "error";
  message?: string;
  backend?: "search_grounding" | "web_search" | null;
  suppliers: Supplier[];
}

/** How supplier search is run: one batched search for all items, or per item. */
export type SupplierMode = "all" | "per_item";

export interface VSmartSupplierCandidate {
  company_name: string;
  website: string;
  contact: string;
  email: string;
  source: string;
  verification_status: "unverified" | "verified" | "rejected";
  search_query: string;
  search_backend: string;
  discovered_at: string;
  verified_by?: string;
  verified_at?: string;
  review_note?: string;
}

export interface VSmartQuote {
  id: string;
  filename: string;
  uploaded_at: string;
  extraction_status: string;
  extracted_text: string;
  suggested_fields: Record<string, { value: string; evidence: string; verified: boolean }>;
  reviewed_fields: Record<string, string | number | boolean | null>;
  review_status: "needs_review" | "reviewed";
  reviewed_by?: string | null;
  reviewed_at?: string | null;
}

export interface VSmartDocumentParseResult {
  files: Array<{
    filename: string;
    status: "parsed" | "no_text" | "ocr_required" | "error";
    extracted_characters: number;
    message?: string;
  }>;
  suggested_inputs: Record<string, string>;
  conflicts: string[];
}

export interface VSmartAiAnalysisResult {
  provider: string;
  fields: Record<string, {
    value: string;
    evidence: string;
    source_file: string;
  }>;
  warnings: string[];
}

export interface VSmartCatalogDraftRecord {
  category: string;
  item_name: string;
  specifications: Record<string, string>;
  evidence: Record<string, string>;
  source_file: string;
  source_row?: number | null;
  source_sheet?: string;
  duplicate_of?: string;
}

export interface VSmartCatalogRecord extends VSmartCatalogDraftRecord {
  id: string;
  source_file_id: string;
  source_url: string;
  created_at: string;
  created_by: string;
  verification_status: "unverified";
}

export interface VSmartCatalogMatch {
  candidate: VSmartCatalogRecord;
  matched_fields: string[];
  missing_fields: string[];
  different_fields: Array<{
    field: string;
    requested: string;
    catalog_value: string;
  }>;
  exact_match: boolean;
  requested_field_count: number;
}

export interface VSmartComposerHandoff {
  id: string;
  itemTag: string;
  description: string;
  connectionType: string;
  pressureRating: string;
  temperatureRating: string;
  quantity: string;
  unit: string;
}

export interface VSmartBid {
  vendor: string;
  currency: string;
  price: string;
  lead_weeks: string;
  technical_score: string;
  capability_score: string;
  mandatory_gates: Record<string, "pass" | "fail" | "pending">;
  evidence_note: string;
}

export interface VSmartEvaluation {
  weights: Record<string, number>;
  ranking: Array<{
    index: number;
    vendor: string;
    eligibility: "eligible" | "non_compliant" | "review_required";
    currency: string;
    components: Record<string, number> | null;
    weighted_score: number | null;
  }>;
  bids: Array<{
    index: number;
    vendor: string;
    eligibility: "eligible" | "non_compliant" | "review_required";
    currency: string;
    components: Record<string, number> | null;
    weighted_score: number | null;
  }>;
  recommendation: string | null;
  status: string;
  warning: string | null;
  criteria_version: string;
  calculated_at: string;
}

export interface VSmartCase {
  id: string;
  owner: string;
  title: string;
  created_at: string;
  updated_at: string;
  inputs: Record<string, string | boolean>;
  rfq_text: string;
  rfq_reviewed: { reviewed: boolean; reviewer?: string; reviewed_at?: string; note?: string };
  discovery_query: string;
  suppliers: VSmartSupplierCandidate[];
  quotes: VSmartQuote[];
  bids: VSmartBid[];
  weights: Record<string, number>;
  evaluation: VSmartEvaluation | null;
  decision: {
    outcome: "endorsed" | "not_endorsed" | "deferred";
    rationale: string;
    reviewer: string;
    reviewed_at: string;
    is_formal_award: false;
  } | null;
  audit: Array<{
    id: string;
    timestamp: string;
    actor: string;
    action: string;
    detail: string;
    [key: string]: unknown;
  }>;
}

/** A supplier saved in the user-curated master list (independent of any run). */
export interface SavedSupplier {
  id: string;
  company_name: string;
  business_scope: string;
  website: string;
  email: string;
  contact: string;
  source: string;
  notes: string;
  tags: string[];
  owner?: string;
  created_at: string;
  updated_at: string;
}

/** Fields a user can set/edit for a curated supplier. */
export type SupplierDraft = Pick<
  SavedSupplier,
  "company_name" | "business_scope" | "website" | "email" | "contact" | "source" | "notes" | "tags"
>;

/** Result of bulk-importing suppliers into the master list. */
export interface SupplierImportResult {
  added: number;
  skipped: number;
  total: number;
}

/** Google-Search grounding quota state shown in the header. */
export interface QuotaStatus {
  state: "ok" | "exhausted" | "unknown";
  model: string | null;
  ts: string | null;
  detail: string | null;
  link: string;
}

/** Trimmed result payload the API returns once a job is done. */
export interface JobResult {
  files_processed: number;
  source_files: string[];
  line_items_count: number;
  line_items: LineItem[];
  rfq_emails: RfqEmail[];
  meta: {
    project_ref?: string | null;
    project_title?: string | null;
    delivery_location?: string | null;
    buyer?: string | null;
  };
  technical_count: number;
  submission_count: number;
  mandatory_count: number;
  suppliers: ProductSuppliers[];
  has_output: boolean;
}

/** Lifecycle state of a processing job. */
export type JobStatus = "queued" | "running" | "done" | "error";

/** A timestamped progress message shown in the job log panel. */
export interface JobLog {
  ts: string;
  message: string;
}

/** A versioned, immutable snapshot of a finished run's output files. */
export interface VersionInfo {
  id: number;
  tag: string;
  ts: string;
  reason: "run" | "reprocess" | "edit" | "delete";
  files: string[];
  files_processed: number;
  line_items_count: number;
}

/** One immutable entry in a job's audit trail. */
export interface AuditEvent {
  ts: string;
  actor: string;
  action: string;
  detail: string;
  version?: number | null;
}

/** Full job state as returned by the backend API. */
export interface Job {
  id: string;
  status: JobStatus;
  stage: string;
  current: number;
  total: number;
  message: string;
  logs: JobLog[];
  error?: string | null;
  files: string[];
  result: JobResult | null;
  email_draft?: EmailDraft | null;
  versions: VersionInfo[];
  audit: AuditEvent[];
  created_at: string;
  object_id?: string | null;
}

/** One saved ITB run shown in the history sidebar. */
export interface HistoryItem {
  id: string;
  status: JobStatus;
  created_at: string;
  title: string;
  subtitle: string;
  line_items_count: number;
  files_count: number;
  project_ref?: string | null;
  buyer?: string | null;
}

/** One user's saved runs, as listed in the admin's user-activity view. */
export interface AdminHistoryOwner {
  owner_id: string;
  username: string;
  display_name: string;
  role: string;
  jobs: HistoryItem[];
}

/** An authenticated account (admin-created). */
export interface AuthUser {
  id: string;
  username: string;
  display_name: string;
  role: "admin" | "user";
  created_at?: string;
  ai_provider?: string;
  supplier_search_provider?: boolean;
  keys?: Record<string, { has_api_key: boolean; api_key_hint: string | null }>;
  has_api_key?: boolean;
}

/** One supported AI provider as exposed by the settings API. */
export interface AiProviderInfo {
  id: string;
  label: string;
  default_model: string;
  models: string[];
  key_url?: string;
  env_key?: string;
  env_key_available?: boolean;
  has_api_key?: boolean;
  api_key_hint?: string | null;
  model?: string | null;
}

/** A user's AI settings (keys are only ever returned masked). */
export interface AiSettings {
  provider: string;
  supplier_search_provider: boolean;
  providers: AiProviderInfo[];
  has_api_key?: boolean;
  api_key_hint?: string | null;
  model?: string | null;
  env_key_available?: boolean;
  fallback_models?: string[];
  default_model?: string;
}
