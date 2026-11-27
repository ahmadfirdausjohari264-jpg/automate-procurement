import { useEffect, useMemo, useRef, useState } from "react";
import {
  downloadEmailAttachments,
  generateEmailDraft,
  listSuppliers,
  parseComposerDeliveryAddress,
  packageComposerAttachments,
  saveEmailDraft,
  uploadEmailAttachments,
} from "../api";
import { encodeMailtoValue, sanitizeEmailText } from "../emailText";
import { collectFilesFromDrop } from "./DropZone";
import type {
  EmailDraft,
  EmailDraftUpdate,
  Job,
  LineItem as JobLineItem,
  SavedSupplier,
  VSmartComposerHandoff,
} from "../types";

type LineItem = {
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
};

type Requirement = {
  id: string;
  text: string;
  checked: boolean;
};

type TemplateFormat = "formal" | "custom";
type ItbParsedData = {
  deliveryAddress: string;
  hasFileAddress: boolean;
};

type ComposerDraft = {
  format: TemplateFormat;
  reference: string;
  client: string;
  title: string;
  quotationDeadline: string;
  deliveryDate: string;
  deliveryAddress: string;
  lineItems: LineItem[];
  requirements: Requirement[];
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  body: string;
  selectedAttachments: string[];
};

type Attachment = {
  id: string;
  file: File;
  selected: boolean;
};

type MatchedSupplier = {
  supplier: SavedSupplier;
  emails: string[];
};

const STORAGE_KEY = "dynaconsurv-email-composer-draft-v1";
const CUSTOM_TEMPLATE_KEY = "dynaconsurv-email-composer-custom-template-v1";
const DEFAULT_ADDRESS_KEY = "dynaconsurv-email-composer-default-address-v1";
const DEFAULT_DELIVERY_ADDRESS =
  "T3-04-03, Tower 3, 7, Jln Lingkaran Tengah 2, Bandar Tasik Selatan, 57000 Kuala Lumpur";
const DYNA_HEADQUARTERS_ADDRESS =
  "T3-04-03, Tower 3, 7, Jln Lingkaran Tengah 2, Bandar Tasik Selatan, 57000 Kuala Lumpur, Wilayah Persekutuan Kuala Lumpur";
const DEFAULT_CUSTOM_TEMPLATE = [
  "Dear {MANUFACTURER} Sales Team,",
  "",
  "Please quote for {ITEM_NAME}.",
  "Model / part number: {MODEL}",
  "Quantity: {QTY}",
  "",
  "Delivery address: {DELIVERY_ADDRESS}",
  "",
  "Best regards,",
].join("\n");
const STANDARD_REQUIREMENTS = [
  "State all commercial exclusions, assumptions, and deviations.",
  "Specify delivery terms in accordance with Incoterms 2020.",
  "Provide the quotation and technical documents in searchable PDF format.",
  "Confirm quotation validity period from the submission deadline.",
];
const allowedExtensions = new Set([".pdf", ".xlsx", ".docx", ".rtf"]);
const inputClass =
  "w-full rounded-lg border border-ink-700 bg-ink-950/75 px-3 py-2.5 font-sans text-sm text-paper-50 placeholder:text-paper-200/35 outline-none transition focus:border-red/70 focus:ring-2 focus:ring-red/10";
const labelClass = "mb-1.5 block font-mono text-[10px] uppercase tracking-[0.12em] text-paper-200/70";
const cardClass = "rounded-2xl border border-ink-700/80 bg-ink-900/70 p-5 shadow-[0_12px_36px_rgba(0,0,0,0.12)]";
const secondaryButton =
  "inline-flex items-center justify-center rounded-lg border border-ink-700 px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-wide text-paper-200/85 transition hover:border-red/50 hover:bg-ink-800/80 hover:text-paper-50 disabled:cursor-not-allowed disabled:opacity-50";

const makeId = () => crypto.randomUUID();

function makeDefaultDraft(): ComposerDraft {
  const draft: ComposerDraft = {
    format: "formal",
    reference: "",
    client: "",
    title: "",
    quotationDeadline: "",
    deliveryDate: "",
    deliveryAddress: DEFAULT_DELIVERY_ADDRESS,
    lineItems: [],
    requirements: [
      ...STANDARD_REQUIREMENTS.map((text) => ({ id: makeId(), text, checked: true })),
    ],
    to: "",
    cc: "",
    bcc: "",
    subject: "",
    body: "",
    selectedAttachments: [],
  };
  draft.subject = buildSubject(draft);
  draft.body = buildFormalBody(draft);
  return draft;
}

function createLineItem(): LineItem {
  return {
    id: makeId(),
    itemNo: "",
    description: "",
    reference: "",
    manufacturer: "",
    model: "",
    connectionType: "",
    pressureRating: "",
    temperatureRating: "",
    accessories: "",
    quantity: "",
    unit: "",
  };
}

function buildSubject(draft: ComposerDraft): string {
  const identifier = draft.reference.trim();
  const title = draft.title.trim();
  if (identifier && title) return `RFQ ${identifier} - ${title}`;
  if (identifier) return `RFQ ${identifier} - Request for Quotation`;
  if (title) return `Request for Quotation - ${title}`;
  return "Request for Quotation";
}

const ITEM_FIELD_PLACEHOLDERS = new Set([
  "gate valve, 8 in, class 300...",
  "valve tag / material code",
  "manufacturer / brand",
  "model or part number",
  "flanged, bw, threaded...",
  "e.g. class 300 / 50 bar",
  "e.g. -20 to 180 °c",
  "actuator, limit switches...",
]);

function activeFieldValue(value: string): string {
  const trimmed = value.trim();
  const normalized = trimmed.toLowerCase().replace(/\s+/g, " ");
  if (
    !normalized
    || ITEM_FIELD_PLACEHOLDERS.has(normalized)
    || /^(?:e\.g\.?|example\b)/i.test(trimmed)
    || /^(?:n\/a|na|none|null|—|-+)$/.test(normalized)
  ) return "";
  return trimmed;
}

function formalBodyForItem(draft: ComposerDraft, item: LineItem): string {
  const itemNo = activeFieldValue(item.itemNo);
  const reference = activeFieldValue(item.reference);
  const manufacturer = activeFieldValue(item.manufacturer);
  const model = activeFieldValue(item.model);
  const description = activeFieldValue(item.description);
  const connectionType = activeFieldValue(item.connectionType);
  const pressureRating = activeFieldValue(item.pressureRating);
  const temperatureRating = activeFieldValue(item.temperatureRating);
  const accessories = activeFieldValue(item.accessories);
  const quantity = activeFieldValue(item.quantity);
  const unit = activeFieldValue(item.unit);
  const itemLabel = model || description || reference;
  const deliveryAddress = activeFieldValue(draft.deliveryAddress);
  const itemDetails: string[] = [];

  if (itemNo || reference) {
    itemDetails.push(
      `- Item No / Reference: ${itemNo}${itemNo && reference ? ` (${reference})` : reference}`,
    );
  }
  if (manufacturer) itemDetails.push(`- Manufacturer: ${manufacturer}`);
  if (model) itemDetails.push(`- Model / Part Number: ${model}`);
  if (description) itemDetails.push(`- Description: ${description}`);
  if (connectionType) itemDetails.push(`- Connection Type: ${connectionType}`);
  if (pressureRating) itemDetails.push(`- Operating Pressure Rating: ${pressureRating}`);
  if (temperatureRating) itemDetails.push(`- Temperature Rating: ${temperatureRating}`);
  if (accessories) itemDetails.push(`- Accessories: ${accessories}`);
  if (quantity) {
    itemDetails.push(`- Quantity: ${[quantity, unit].filter(Boolean).join(" ")}`);
  }

  const lines = [
    "Dear Sales Team,",
    "",
    itemLabel
      ? `I would like to request a formal quotation for the following (${itemLabel})`
      : "I would like to request a formal quotation for the following item.",
  ];
  if (itemDetails.length) lines.push("", "Item Details:", ...itemDetails);
  lines.push(
    "",
    "Please include the following details in your quotation:",
    "",
    `1. Unit price and total price${deliveryAddress ? ", including delivery charges to the address below." : ", including any delivery charges."}`,
    "2. Estimated lead time for delivery (Please specify if Ex-Stock Singapore or Malaysia, or if it requires custom factory assembly).",
    "3. Payment terms and conditions.",
    "4. Validity period of the quote.",
    "5. Technical Data Sheet.",
  );
  if (deliveryAddress) lines.push("", "Delivery Address:", deliveryAddress);
  lines.push(
    "",
    "Thank you, and I look forward to receiving your quotation.",
  );
  return lines.join("\n");
}

function buildFormalBody(draft: ComposerDraft): string {
  const items = draft.lineItems.length ? draft.lineItems : [{
    id: "",
    itemNo: "",
    description: "",
    reference: "",
    manufacturer: "",
    model: "",
    connectionType: "",
    pressureRating: "",
    temperatureRating: "",
    accessories: "",
    quantity: "",
    unit: "",
  }];
  return sanitizeEmailText(items.map((item) => formalBodyForItem(draft, item)).join("\n\n"));
}

function renderCustomTemplate(template: string, draft: ComposerDraft): string {
  const item = draft.lineItems[0];
  const tags: Record<string, string> = {
    ITEM_NAME: item?.description.trim() || item?.model.trim() || "",
    MANUFACTURER: item?.manufacturer.trim() || "",
    MODEL: item?.model.trim() || item?.reference.trim() || "",
    QTY: [item?.quantity.trim(), item?.unit.trim()].filter(Boolean).join(" "),
    DELIVERY_ADDRESS: draft.deliveryAddress,
  };
  return sanitizeEmailText(template.replace(/\{(ITEM_NAME|MANUFACTURER|MODEL|QTY|DELIVERY_ADDRESS)\}/g, (_match, tag: string) => tags[tag] ?? ""));
}

function bodyForFormat(format: TemplateFormat, draft: ComposerDraft, customTemplate: string): string {
  const body = format === "formal"
    ? buildFormalBody(draft)
    : renderCustomTemplate(customTemplate, draft);
  const requirements = draft.requirements
    .filter((requirement) => requirement.checked && requirement.text.trim())
    .map((requirement) => `- ${requirement.text.trim()}`);
  return sanitizeEmailText(requirements.length
    ? `${body}\n\nAdditional Requirements:\n${requirements.join("\n")}`
    : body);
}

function normalizeTagText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

const TAG_MATCH_STOPWORDS = new Set([
  "a", "an", "and", "by", "for", "from", "in", "of", "on", "or", "the", "to",
  "with", "class", "supplier", "suppliers", "approved",
]);

function keywordForms(value: string): Set<string> {
  const word = normalizeTagText(value);
  const forms = new Set([word]);
  if (word.length > 4 && word.endsWith("ies")) forms.add(`${word.slice(0, -3)}y`);
  else if (word.length > 4 && word.endsWith("s")) forms.add(word.slice(0, -1));
  if (word === "press" || word.startsWith("press")) forms.add("pressure");
  if (word === "pressure") forms.add("press");
  if (word === "reg") forms.add("regulator");
  if (word === "regulator") forms.add("reg");
  if (word === "actuated" || word === "actuators") forms.add("actuator");
  if (word === "actuator") forms.add("actuated");
  return forms;
}

function specificationWords(value: string): string[] {
  return normalizeTagText(value)
    .split(" ")
    .filter((word) => word.length >= 3 && !/^\d+$/.test(word) && !TAG_MATCH_STOPWORDS.has(word));
}

function supplierEmails(value: string): string[] {
  return [...new Set(
    value.split(/[;,\n]+/)
      .map((email) => email.trim())
      .filter((email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)),
  )];
}

function supplierMatchesSpecifications(supplier: SavedSupplier, draft: ComposerDraft): boolean {
  const specification = normalizeTagText([
    draft.title,
    draft.client,
    ...draft.lineItems.flatMap((item) => [
      item.description,
      item.reference,
      item.manufacturer,
      item.model,
      item.connectionType,
      item.pressureRating,
      item.temperatureRating,
      item.accessories,
    ]),
  ].join(" "));
  if (!specification) return false;
  const words = specificationWords(specification);
  const specificationForms = new Set(words.flatMap((word) => [...keywordForms(word)]));
  const containsPhrase = (phrase: string) =>
    ` ${specification} `.includes(` ${normalizeTagText(phrase)} `);

  const rawTags: unknown = supplier.tags;
  const tags = (Array.isArray(rawTags)
    ? rawTags
    : typeof rawTags === "string"
      ? rawTags.split(/[;,\n]+/)
      : [])
    .filter((tag): tag is string => typeof tag === "string")
    .map(normalizeTagText)
    .filter(Boolean);
  return tags.some((tag) => {
    const asmeClass = tag.match(/^asme (\d+)$/);
    if (asmeClass) {
      return containsPhrase(`asme ${asmeClass[1]}`)
        || containsPhrase(`class ${asmeClass[1]}`);
    }
    if (containsPhrase(tag)) return true;
    const tagWords = specificationWords(tag);
    return tagWords.some((tagWord) =>
      [...keywordForms(tagWord)].some((form) =>
        [...specificationForms].some((specificationWord) =>
          specificationWord === form
          || (form.length >= 3 && specificationWord.length >= 3
            && (specificationWord.includes(form) || form.includes(specificationWord))),
        ),
      ),
    );
  });
}

function combineBccRecipients(manualBcc: string, autoMatched: MatchedSupplier[]): string {
  const recipients = [
    ...supplierEmails(manualBcc),
    ...autoMatched.flatMap((match) => match.emails),
  ];
  const unique = [...new Map(recipients.map((email) => [email.toLowerCase(), email])).values()];
  return unique.join("; ");
}

function encodeMailtoRecipients(value: string): string {
  return supplierEmails(value).map((email) => encodeURIComponent(email)).join("%3B");
}

function dateInputValue(value: string | undefined): string {
  if (!value) return "";
  const iso = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = value.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  return "";
}

function itemSpec(item: JobLineItem, labels: string[]): string {
  const found = (item.specs ?? []).find((spec) => {
    const name = spec.parameter.toLowerCase();
    return labels.some((label) => name.includes(label));
  });
  return found?.value ?? "";
}

function draftFromJob(job: Job, email: EmailDraft, customTemplate: string): ComposerDraft {
  const result = job.result;
  const summary = email.summary ?? {};
  const lineItems = Array.isArray(email.composer_line_items)
    ? email.composer_line_items.map((item) => ({ ...createLineItem(), ...item }))
    : (result?.line_items ?? []).map((item, index): LineItem => ({
        id: `job-${index}-${item.item_no ?? item.item_number ?? index}`,
        itemNo: item.item_no ?? String(index + 1),
        description: item.item_name ?? item.description ?? "",
        reference: item.item_number ?? "",
        manufacturer: itemSpec(item, ["manufacturer", "brand"]),
        model: itemSpec(item, ["model", "part number"]),
        connectionType: itemSpec(item, ["connection", "end type"]),
        pressureRating: itemSpec(item, ["pressure rating", "pressure class", "class"]),
        temperatureRating: itemSpec(item, ["temperature rating", "temperature range", "temperature"]),
        accessories: itemSpec(item, ["accessories", "accessory"]),
        quantity: item.qty ?? "",
        unit: item.uom ?? "",
      }));
  const requirements = Array.isArray(email.composer_requirements)
    ? email.composer_requirements
    : makeDefaultDraft().requirements;
  const draft: ComposerDraft = {
    ...makeDefaultDraft(),
    format: email.template_format === "custom" || (!email.template_format && email.edited)
      ? "custom"
      : "formal",
    reference: summary.reference ?? result?.meta.project_ref ?? "",
    client: summary.client ?? result?.meta.buyer ?? "",
    title: summary.title ?? result?.meta.project_title ?? "",
    quotationDeadline: dateInputValue(summary.quotation_deadline ?? summary.submission_deadline),
    deliveryDate: dateInputValue(summary.delivery_date),
    deliveryAddress: summary.delivery_address ?? result?.meta.delivery_location ?? DEFAULT_DELIVERY_ADDRESS,
    lineItems,
    requirements,
    to: email.to ?? "",
    cc: email.cc ?? "",
    bcc: email.bcc ?? "",
    subject: email.subject || "",
    body: email.body || "",
    selectedAttachments: email.selected_attachments ?? [],
  };
  if (!email.edited || !email.body) {
    draft.subject = sanitizeEmailText(buildSubject(draft));
    draft.body = bodyForFormat(draft.format, draft, email.custom_template || customTemplate);
  }
  return draft;
}

function validateFiles(files: File[]): { accepted: File[]; rejected: string[] } {
  const accepted: File[] = [];
  const rejected: string[] = [];
  for (const file of files) {
    const extension = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
    if (allowedExtensions.has(extension)) accepted.push(file);
    else rejected.push(file.name);
  }
  return { accepted, rejected };
}

export default function GenerateEmailView({
  job,
  onJobUpdated,
  onBack,
  vsmartHandoff,
  onVSmartHandoffApplied,
}: {
  job?: Job;
  onJobUpdated?: (job: Job) => void;
  onBack?: () => void;
  vsmartHandoff?: VSmartComposerHandoff | null;
  onVSmartHandoffApplied?: (id: string) => void;
}) {
  const [draft, setDraft] = useState<ComposerDraft>(makeDefaultDraft);
  const [customTemplate, setCustomTemplate] = useState(DEFAULT_CUSTOM_TEMPLATE);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [jobEmailDraft, setJobEmailDraft] = useState<EmailDraft | null>(job?.email_draft ?? null);
  const [defaultDeliveryAddress, setDefaultDeliveryAddress] = useState(DEFAULT_DELIVERY_ADDRESS);
  const [itbParsedData, setItbParsedData] = useState<ItbParsedData>({
    deliveryAddress: DEFAULT_DELIVERY_ADDRESS,
    hasFileAddress: false,
  });
  const [deliveryAddressEdited, setDeliveryAddressEdited] = useState(false);
  const [autoBccEnabled, setAutoBccEnabled] = useState(true);
  const [directorySuppliers, setDirectorySuppliers] = useState<SavedSupplier[]>([]);
  const [directoryLoading, setDirectoryLoading] = useState(true);
  const [excludedSupplierIds, setExcludedSupplierIds] = useState<string[]>([]);
  const [bccInput, setBccInput] = useState("");
  const [bccExpanded, setBccExpanded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [saving, setSaving] = useState(false);
  const [packaging, setPackaging] = useState(false);
  const [savedAt, setSavedAt] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(Boolean(job));
  const [bodyEdited, setBodyEdited] = useState(false);
  const [subjectEdited, setSubjectEdited] = useState(false);
  const customTemplateRef = useRef<HTMLTextAreaElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const appliedVSmartHandoffId = useRef<string | null>(null);

  useEffect(() => {
    if (!vsmartHandoff || appliedVSmartHandoffId.current === vsmartHandoff.id) return;
    appliedVSmartHandoffId.current = vsmartHandoff.id;
    const lineItem: LineItem = {
      ...createLineItem(),
      itemNo: vsmartHandoff.itemTag,
      description: vsmartHandoff.description,
      connectionType: vsmartHandoff.connectionType,
      pressureRating: vsmartHandoff.pressureRating,
      temperatureRating: vsmartHandoff.temperatureRating,
      quantity: vsmartHandoff.quantity,
      unit: vsmartHandoff.unit,
    };
    setDraft((current) => {
      const next = {
        ...current,
        lineItems: [...current.lineItems, lineItem],
      };
      if (!subjectEdited) next.subject = sanitizeEmailText(buildSubject(next));
      if (!bodyEdited) {
        next.body = bodyForFormat(next.format, next, customTemplate);
      } else {
        const addition = vsmartHandoff.description.trim();
        next.body = `${current.body.trimEnd()}${current.body.trim() ? "\n\n" : ""}${addition}`;
      }
      return next;
    });
    setNotice("Added the reviewed V-SMART draft specification. Verify it before sending.");
    onVSmartHandoffApplied?.(vsmartHandoff.id);
  }, [
    bodyEdited,
    customTemplate,
    onVSmartHandoffApplied,
    subjectEdited,
    vsmartHandoff,
  ]);

  useEffect(() => {
    let cancelled = false;
    setDirectoryLoading(true);
    listSuppliers()
      .then((suppliers) => {
        if (!cancelled) setDirectorySuppliers(suppliers);
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setError(cause instanceof Error
            ? `Could not load the contractor directory: ${cause.message}`
            : "Could not load the contractor directory.");
        }
      })
      .finally(() => {
        if (!cancelled) setDirectoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (job) {
      let cancelled = false;
      setLoading(true);
      setError("");
      setExcludedSupplierIds([]);
      const loadJobDraft = async () => {
        try {
          let currentJob = job;
          if (!currentJob.email_draft) {
            currentJob = await generateEmailDraft(currentJob.id, false, "pipeline");
          }
          if (cancelled) return;
          const currentEmailDraft = currentJob.email_draft;
          if (!currentEmailDraft) throw new Error("The server did not return an email draft.");
          onJobUpdated?.(currentJob);
          setJobEmailDraft(currentEmailDraft);
          setExcludedSupplierIds(currentEmailDraft.composer_excluded_supplier_ids ?? []);
          const preferredAddress =
            localStorage.getItem(DEFAULT_ADDRESS_KEY)?.trim() || DEFAULT_DELIVERY_ADDRESS;
          setDefaultDeliveryAddress(preferredAddress);
          const extractedAddress =
            currentEmailDraft.composer_file_delivery_address?.trim()
            || currentJob.result?.meta.delivery_location?.trim()
            || (!currentEmailDraft.edited ? currentEmailDraft.summary?.delivery_address?.trim() : "")
            || "";
          const parsedAddress = extractedAddress || preferredAddress;
          setItbParsedData({
            deliveryAddress: parsedAddress,
            hasFileAddress: Boolean(extractedAddress),
          });
          const format = currentEmailDraft.custom_template
            || localStorage.getItem(CUSTOM_TEMPLATE_KEY)
            || DEFAULT_CUSTOM_TEMPLATE;
          setCustomTemplate(format);
          const loadedDraft = draftFromJob(currentJob, currentEmailDraft, format);
          if (!currentEmailDraft.edited) {
            loadedDraft.deliveryAddress = parsedAddress;
            loadedDraft.body = bodyForFormat(loadedDraft.format, loadedDraft, format);
          }
          setDeliveryAddressEdited(loadedDraft.deliveryAddress !== parsedAddress);
          setDraft(loadedDraft);
          setBodyEdited(Boolean(currentEmailDraft.edited));
          setSubjectEdited(Boolean(currentEmailDraft.edited));
        } catch (cause) {
          if (!cancelled) {
            setError(cause instanceof Error ? cause.message : String(cause));
          }
        } finally {
          if (!cancelled) setLoading(false);
        }
      };
      void loadJobDraft();
      return () => {
        cancelled = true;
      };
    }

    setLoading(false);
    try {
      const preferredAddress =
        localStorage.getItem(DEFAULT_ADDRESS_KEY)?.trim() || DEFAULT_DELIVERY_ADDRESS;
      setDefaultDeliveryAddress(preferredAddress);
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        setItbParsedData({ deliveryAddress: preferredAddress, hasFileAddress: false });
        setExcludedSupplierIds([]);
        setDeliveryAddressEdited(false);
        setDraft((current) => {
          const next = { ...current, deliveryAddress: preferredAddress };
          return { ...next, body: bodyForFormat(next.format, next, DEFAULT_CUSTOM_TEMPLATE) };
        });
        return;
      }
      const saved = JSON.parse(raw) as {
        draft?: Partial<ComposerDraft>;
        savedAt?: string;
        bodyEdited?: boolean;
        subjectEdited?: boolean;
        excludedSupplierIds?: string[];
        fileDeliveryAddress?: string;
        hasFileAddress?: boolean;
      };
      if (!saved.draft || typeof saved.draft !== "object") {
        throw new Error("The saved data does not contain a valid draft.");
      }
      const defaults = makeDefaultDraft();
      const wasTenderFormat = String(saved.draft.format) === "tender";
      const format: TemplateFormat = saved.draft.format === "custom" ? "custom" : "formal";
      const restored = {
        ...defaults,
        ...saved.draft,
        format,
        lineItems: Array.isArray(saved.draft.lineItems)
          ? saved.draft.lineItems.map((item) => ({ ...createLineItem(), ...item }))
          : [],
        requirements: Array.isArray(saved.draft.requirements) ? saved.draft.requirements : defaults.requirements,
      } as ComposerDraft;
      const hasFileAddress = Boolean(saved.hasFileAddress && saved.fileDeliveryAddress?.trim());
      const fileDeliveryAddress = hasFileAddress
        ? saved.fileDeliveryAddress?.trim() || preferredAddress
        : preferredAddress;
      setItbParsedData({ deliveryAddress: fileDeliveryAddress, hasFileAddress });
      setDeliveryAddressEdited(restored.deliveryAddress !== fileDeliveryAddress);
      setDraft({
        ...restored,
        subject: restored.subject || buildSubject(restored),
        body: wasTenderFormat && !saved.bodyEdited
          ? bodyForFormat(format, restored, DEFAULT_CUSTOM_TEMPLATE)
          : restored.body || bodyForFormat(format, restored, DEFAULT_CUSTOM_TEMPLATE),
      });
      setSavedAt(typeof saved.savedAt === "string" ? saved.savedAt : "");
      setExcludedSupplierIds(Array.isArray(saved.excludedSupplierIds) ? saved.excludedSupplierIds : []);
      setBodyEdited(Boolean(saved.bodyEdited));
      setSubjectEdited(Boolean(saved.subjectEdited));
      setNotice("Restored your saved email draft from this browser.");
    } catch (cause) {
      setError(cause instanceof Error
        ? `Could not restore the browser draft: ${cause.message}`
        : "Could not restore the browser draft.");
    }
  }, [job?.id]);

  useEffect(() => {
    if (job) return;
    try {
      const saved = localStorage.getItem(CUSTOM_TEMPLATE_KEY);
      if (saved === null) return;
      setCustomTemplate(saved);
    } catch (cause) {
      setError(cause instanceof Error
        ? `Could not load the saved custom format: ${cause.message}`
        : "Could not load the saved custom format.");
    }
  }, [job?.id]);

  const selectedAttachments = useMemo(
    () => attachments.filter((item) => item.selected),
    [attachments],
  );
  const jobAttachments = jobEmailDraft?.available_attachments ?? [];
  const tagMatchedSuppliers = useMemo(
    () => directorySuppliers
      .filter((supplier) => supplier.email && supplierMatchesSpecifications(supplier, draft))
      .map((supplier): MatchedSupplier => ({
        supplier,
        emails: supplierEmails(supplier.email),
      }))
      .filter((match) => match.emails.length > 0),
    [directorySuppliers, draft],
  );
  const autoMatchedSuppliers = useMemo(
    () => tagMatchedSuppliers.filter((match) => !excludedSupplierIds.includes(match.supplier.id)),
    [tagMatchedSuppliers, excludedSupplierIds],
  );
  const effectiveBcc = autoBccEnabled
    ? combineBccRecipients(draft.bcc, autoMatchedSuppliers)
    : draft.bcc;
  const manualBccRecipients = supplierEmails(draft.bcc).filter((email) =>
    !autoBccEnabled || !autoMatchedSuppliers.some((match) =>
      match.emails.some((matchedEmail) => matchedEmail.toLowerCase() === email.toLowerCase()),
    ),
  );
  const hasSelectedAttachments = job
    ? draft.selectedAttachments.length > 0
    : selectedAttachments.length > 0;

  const updateDraft = <K extends keyof ComposerDraft>(key: K, value: ComposerDraft[K]) => {
    if (key === "body") {
      setBodyEdited(true);
      setDraft((current) => ({ ...current, [key]: value }));
    } else if (key === "subject") {
      setSubjectEdited(true);
      setDraft((current) => ({ ...current, [key]: value }));
    } else {
      setDraft((current) => {
        const next = { ...current, [key]: value };
        if (!subjectEdited) next.subject = sanitizeEmailText(buildSubject(next));
        if (bodyEdited) return next;
        return { ...next, body: bodyForFormat(current.format, next, customTemplate) };
      });
    }
    setNotice("");
  };

  const commitBccRecipients = (value: string): string => {
    const candidates = value.split(/[;,\n]+/).map((email) => email.trim()).filter(Boolean);
    const valid = candidates.filter((email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
    const invalid = candidates.filter((email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
    if (valid.length) {
      const recipients = [
        ...supplierEmails(draft.bcc),
        ...valid,
      ];
      const unique = [...new Map(recipients.map((email) => [email.toLowerCase(), email])).values()];
      updateDraft("bcc", unique.join("; "));
    }
    return invalid.join("; ");
  };

  const removeManualBccRecipient = (email: string) => {
    updateDraft(
      "bcc",
      supplierEmails(draft.bcc)
        .filter((recipient) => recipient.toLowerCase() !== email.toLowerCase())
        .join("; "),
    );
  };

  const clearAllBccRecipients = () => {
    updateDraft("bcc", "");
    setBccInput("");
    if (autoBccEnabled) {
      setExcludedSupplierIds(tagMatchedSuppliers.map(({ supplier }) => supplier.id));
    }
  };

  const renderAutoMatchedSupplier = (
    { supplier, emails }: MatchedSupplier,
    isVisible = true,
  ) => (
    <span
      key={supplier.id}
      title={emails.join("; ")}
      className="flex max-w-full items-center gap-1.5 rounded-md border border-[#9E0000]/60 bg-[#4D0000]/50 px-2.5 py-1 font-mono text-xs text-white"
    >
      <span className="max-w-56 truncate">{supplier.company_name || emails[0]}</span>
      <button
        type="button"
        tabIndex={isVisible ? undefined : -1}
        aria-label={`Remove ${supplier.company_name || emails[0]} from auto-matched BCC`}
        onClick={() => setExcludedSupplierIds((current) => (
          current.includes(supplier.id) ? current : [...current, supplier.id]
        ))}
        className="shrink-0 text-white/70 transition hover:text-white"
      >
        ×
      </button>
    </span>
  );

  const applyParsedDeliveryAddress = (address: string | null) => {
    const extractedAddress = address?.trim() || "";
    const fileAddress = extractedAddress || defaultDeliveryAddress;
    setItbParsedData({
      deliveryAddress: fileAddress,
      hasFileAddress: Boolean(extractedAddress),
    });
    if (!deliveryAddressEdited) {
      setDraft((current) => {
        const next = { ...current, deliveryAddress: fileAddress };
        return bodyEdited
          ? next
          : { ...next, body: bodyForFormat(current.format, next, customTemplate) };
      });
    }
    setNotice(address
      ? "Delivery address extracted from the tender document."
      : "No delivery address found; using your saved default address.");
  };

  const updateLineItem = (id: string, key: keyof Omit<LineItem, "id">, value: string) => {
    setDraft((current) => {
      const next = {
        ...current,
        lineItems: current.lineItems.map((item) => item.id === id ? { ...item, [key]: value } : item),
      };
      return bodyEdited
        ? next
        : { ...next, body: bodyForFormat(current.format, next, customTemplate) };
    });
  };

  const updateRequirement = (id: string, patch: Partial<Requirement>) => {
    setDraft((current) => {
      const next = {
        ...current,
        requirements: current.requirements.map((item) => item.id === id ? { ...item, ...patch } : item),
      };
      return bodyEdited
        ? next
        : { ...next, body: bodyForFormat(current.format, next, customTemplate) };
    });
  };

  const selectFormat = (format: TemplateFormat) => {
    setBodyEdited(false);
    setSubjectEdited(false);
    setDraft((current) => ({
      ...current,
      format,
      subject: sanitizeEmailText(buildSubject(current)),
      body: bodyForFormat(format, current, customTemplate),
    }));
    setNotice("");
  };

  const updateCustomTemplate = (value: string) => {
    setCustomTemplate(value);
    if (draft.format === "custom") {
      setBodyEdited(false);
      setDraft((current) => ({
        ...current,
        body: renderCustomTemplate(value, current),
      }));
    }
  };

  const insertCustomTag = (tag: string) => {
    const textarea = customTemplateRef.current;
    if (!textarea) {
      updateCustomTemplate(`${customTemplate}${tag}`);
      return;
    }
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const next = `${customTemplate.slice(0, start)}${tag}${customTemplate.slice(end)}`;
    updateCustomTemplate(next);
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(start + tag.length, start + tag.length);
    });
  };

  const saveCustomFormat = () => {
    try {
      localStorage.setItem(CUSTOM_TEMPLATE_KEY, customTemplate);
      setError("");
      setNotice("Custom email format saved in this browser.");
    } catch (cause) {
      setError(cause instanceof Error
        ? `Could not save the custom format: ${cause.message}`
        : "Could not save the custom format.");
    }
  };

  const addFiles = async (incoming: File[]) => {
    const { accepted, rejected } = validateFiles(incoming);
    if (accepted.length && job) {
      setSaving(true);
      setError("");
      try {
        const updated = await uploadEmailAttachments(job.id, accepted);
        const savedDraft = updated.email_draft;
        if (!savedDraft) throw new Error("The server did not return the updated email draft.");
        const previousIds = new Set(jobEmailDraft?.available_attachments.map((item) => item.id) ?? []);
        const addedIds = savedDraft.available_attachments
          .filter((item) => item.kind === "uploaded" && !previousIds.has(item.id))
          .map((item) => item.id);
        onJobUpdated?.(updated);
        setJobEmailDraft(savedDraft);
        setDraft((current) => ({
          ...current,
          selectedAttachments: [...new Set([...current.selectedAttachments, ...addedIds])],
        }));
        setNotice(`${accepted.length} attachment(s) added to this JobList draft.`);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setSaving(false);
      }
    } else if (accepted.length) {
      setAttachments((current) => [
        ...current,
        ...accepted.map((file) => ({ id: makeId(), file, selected: true })),
      ]);
      setError("");
      setNotice(`${accepted.length} attachment(s) added for this session.`);
    }
    if (accepted.length) {
      try {
        setNotice("Extracting delivery address from the tender document…");
        const address = await parseComposerDeliveryAddress(accepted);
        applyParsedDeliveryAddress(address);
      } catch (cause) {
        setError(cause instanceof Error
          ? `Could not parse a delivery address from the tender: ${cause.message}`
          : "Could not parse a delivery address from the tender.");
      }
    }
    if (rejected.length) {
      setError(`Unsupported file type: ${rejected.join(", ")}. Choose PDF, XLSX, DOCX, or RTF files.`);
    } else if (!job) {
      setError("");
    }
  };

  const regenerateEmail = () => {
    setBodyEdited(false);
    setSubjectEdited(false);
    setDeliveryAddressEdited(false);
    setDraft((current) => ({
      ...current,
      deliveryAddress: itbParsedData.deliveryAddress,
      subject: sanitizeEmailText(buildSubject(current)),
      body: bodyForFormat(
        current.format,
        { ...current, deliveryAddress: itbParsedData.deliveryAddress },
        customTemplate,
      ),
    }));
    setError("");
    setNotice("Email text regenerated from the selected format and current tender details.");
  };

  const saveDraft = async () => {
    setSaving(true);
    setError("");
    try {
      if (job) {
        if (!jobEmailDraft) throw new Error("The JobList email draft has not loaded.");
        const summary: EmailDraft["summary"] = {
          ...jobEmailDraft.summary,
          reference: draft.reference,
          client: draft.client,
          title: draft.title,
          item_count: draft.lineItems.length,
          quotation_deadline: draft.quotationDeadline,
          submission_deadline: draft.quotationDeadline,
          delivery_date: draft.deliveryDate,
          delivery_address: draft.deliveryAddress,
        };
        const values: EmailDraftUpdate = {
          mode: "scratch",
          to: draft.to,
          cc: draft.cc,
          bcc: draft.bcc,
          subject: sanitizeEmailText(draft.subject),
          body: sanitizeEmailText(draft.body),
          selected_attachments: draft.selectedAttachments,
          summary,
          template_format: draft.format,
          custom_template: customTemplate,
          composer_line_items: draft.lineItems,
          composer_requirements: draft.requirements,
          composer_excluded_supplier_ids: excludedSupplierIds,
          composer_file_delivery_address: itbParsedData.hasFileAddress
            ? itbParsedData.deliveryAddress
            : "",
        };
        const updated = await saveEmailDraft(job.id, values);
        if (!updated.email_draft) throw new Error("The server did not return the saved email draft.");
        onJobUpdated?.(updated);
        setJobEmailDraft(updated.email_draft);
        setSavedAt(updated.email_draft.updated_at);
        setNotice("Draft saved to this JobList run.");
        return;
      }
      const timestamp = new Date().toISOString();
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        draft,
        savedAt: timestamp,
        bodyEdited,
        subjectEdited,
        excludedSupplierIds,
        fileDeliveryAddress: itbParsedData.hasFileAddress
          ? itbParsedData.deliveryAddress
          : "",
        hasFileAddress: itbParsedData.hasFileAddress,
      }));
      setSavedAt(timestamp);
      setNotice("Draft saved in this browser. Re-select local files after a page reload.");
    } catch (cause) {
      setError(cause instanceof Error ? `Could not save this browser draft: ${cause.message}` : "Could not save this browser draft.");
    } finally {
      setSaving(false);
    }
  };

  const emailText = () => {
    const subject = sanitizeEmailText(draft.subject);
    const body = sanitizeEmailText(draft.body);
    return `${subject ? `Subject: ${subject}\n\n` : ""}${body}`;
  };

  const copyEmail = async () => {
    try {
      await navigator.clipboard.writeText(emailText());
      setError("");
      setNotice("Sanitized email text copied to the clipboard.");
    } catch {
      setError("Could not copy the email. Check clipboard permissions and try again.");
    }
  };

  const downloadDraft = () => {
    const text = emailText();
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `rfq-email-${draft.reference.trim() || "draft"}.txt`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const openInEmail = () => {
    const params = [
      draft.cc.trim() ? `cc=${encodeMailtoRecipients(draft.cc)}` : "",
      effectiveBcc.trim() ? `bcc=${encodeMailtoRecipients(effectiveBcc)}` : "",
      `subject=${encodeMailtoValue(draft.subject)}`,
      `body=${encodeMailtoValue(draft.body)}`,
    ].filter(Boolean);
    window.location.href = `mailto:${encodeURIComponent(draft.to.trim())}?${params.join("&")}`;
  };

  const downloadAttachments = async () => {
    if (!hasSelectedAttachments) {
      setError("Select at least one attachment before downloading the ZIP package.");
      return;
    }
    setPackaging(true);
    setError("");
    try {
      if (job) {
        await downloadEmailAttachments(job.id, draft.selectedAttachments);
        setNotice("Selected JobList attachments downloaded as a ZIP package.");
      } else {
        await packageComposerAttachments(selectedAttachments.map((item) => item.file));
        setNotice("Selected files packaged as a ZIP. Add that ZIP to the open email manually.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPackaging(false);
    }
  };

  const toggleAutoBcc = () => {
    setAutoBccEnabled((enabled) => !enabled);
    setExcludedSupplierIds([]);
    setBccInput("");
    setBccExpanded(false);
  };

  const revertToFileAddress = () => {
    setDeliveryAddressEdited(false);
    updateDraft("deliveryAddress", itbParsedData.deliveryAddress || defaultDeliveryAddress);
  };

  const deliverToDyna = () => {
    setDeliveryAddressEdited(true);
    updateDraft("deliveryAddress", DYNA_HEADQUARTERS_ADDRESS);
  };

  if (loading) {
    return (
      <div className="space-y-5 pb-8 pt-6">
        <p className="font-mono text-xs uppercase tracking-[0.3em] text-rose/85">SECTION 01 / 02 — EMAIL COMPOSER</p>
        <div className="rounded-2xl border border-ink-700 bg-ink-900/70 p-6 font-mono text-sm text-paper-200/85">
          Loading the JobList email draft…
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-10 pt-6">
      <header className="flex flex-wrap items-start justify-between gap-4 pb-1">
        <div>
        <p className="font-mono text-xs uppercase tracking-[0.3em] text-rose/85">
          SECTION 01 / 02 — EMAIL COMPOSER
        </p>
        <h1 className="mt-4 font-mono text-3xl font-semibold leading-tight text-paper-50 sm:text-5xl">
          Draft an RFQ email.
        </h1>
        <p className="mt-4 max-w-3xl font-sans text-sm leading-relaxed text-paper-200/85">
          Manually enter tender details, line items, and requirements to generate a clean specification email for suppliers.
        </p>
        {savedAt && <p className="mt-3 font-mono text-[10px] text-paper-200/50">Last saved {new Date(savedAt).toLocaleString()}</p>}
        </div>
        {onBack && (
          <button type="button" className={secondaryButton} onClick={onBack}>
            ← Back to JobList
          </button>
        )}
      </header>

      {error && <p role="alert" className="rounded-lg border border-danger/40 bg-danger/5 p-3 font-mono text-xs text-danger">{error}</p>}
      {notice && <p role="status" className="rounded-lg border border-teal/30 bg-teal/5 px-3 py-2 font-mono text-xs text-teal">{notice}</p>}

      <div className="grid items-start gap-5 xl:grid-cols-2">
        <section className={cardClass}>
          <CardHeading number="A" title="Tender & client details" />
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <label><span className={labelClass}>Tender / RFQ reference</span><input className={inputClass} value={draft.reference} onChange={(event) => updateDraft("reference", event.target.value)} placeholder="6000000425" /></label>
            <label><span className={labelClass}>Client name</span><input className={inputClass} value={draft.client} onChange={(event) => updateDraft("client", event.target.value)} placeholder="Searah Malaysia / PETRONAS" /></label>
            <label className="sm:col-span-2"><span className={labelClass}>Tender title</span><input className={inputClass} value={draft.title} onChange={(event) => updateDraft("title", event.target.value)} placeholder="PURCHASE OF VALVE" /></label>
            <label><span className={labelClass}>Quotation deadline</span><input type="date" className={inputClass} value={draft.quotationDeadline} onChange={(event) => updateDraft("quotationDeadline", event.target.value)} /></label>
            <label><span className={labelClass}>Delivery date</span><input type="date" className={inputClass} value={draft.deliveryDate} onChange={(event) => updateDraft("deliveryDate", event.target.value)} /></label>
            <div className="sm:col-span-2">
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-paper-200/70">Delivery address</span>
                <div className="flex shrink-0 flex-wrap items-center justify-end gap-x-3 gap-y-1">
                  <button type="button" className="font-mono text-[9px] uppercase tracking-wide text-emerald-400 transition hover:text-emerald-300" onClick={deliverToDyna}>
                    Deliver to Dyna
                  </button>
                  <button type="button" className="font-mono text-[9px] uppercase tracking-wide text-paper-200/70 transition hover:text-paper-50" onClick={revertToFileAddress}>
                    Revert to File Address
                  </button>
                </div>
              </div>
              <textarea className={`${inputClass} min-h-24 resize-y`} value={draft.deliveryAddress} onChange={(event) => {
                setDeliveryAddressEdited(true);
                updateDraft("deliveryAddress", event.target.value);
              }} placeholder="Client / site delivery location" />
            </div>
          </div>
        </section>

        <section className={cardClass}>
          <div className="flex items-start justify-between gap-3">
            <CardHeading number="B" title="Line items & specifications" />
            <button type="button" className={secondaryButton} onClick={() => updateDraft("lineItems", [...draft.lineItems, createLineItem()])}>+ Add line item</button>
          </div>
          <div className="mt-5 space-y-3">
            {draft.lineItems.length === 0 && <p className="rounded-lg border border-dashed border-ink-700 p-4 font-mono text-[10px] text-paper-200/55">No line items yet. Add one to start the RFQ item list.</p>}
            {draft.lineItems.map((item, index) => (
              <div key={item.id} className="rounded-xl border border-ink-700/80 bg-ink-950/35 p-3">
                <div className="mb-3 flex items-center justify-between">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-rose/80">Item {String(index + 1).padStart(2, "0")}</span>
                  <button type="button" className="font-mono text-[9px] uppercase text-paper-200/50 transition hover:text-danger" onClick={() => updateDraft("lineItems", draft.lineItems.filter((row) => row.id !== item.id))}>Remove</button>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label><span className={labelClass}>Item no.</span><input className={inputClass} value={item.itemNo} onChange={(event) => updateLineItem(item.id, "itemNo", event.target.value)} placeholder="01" /></label>
                  <label><span className={labelClass}>Reference code</span><input className={inputClass} value={item.reference} onChange={(event) => updateLineItem(item.id, "reference", event.target.value)} placeholder="Valve tag / material code" /></label>
                  <label><span className={labelClass}>Manufacturer</span><input className={inputClass} value={item.manufacturer} onChange={(event) => updateLineItem(item.id, "manufacturer", event.target.value)} placeholder="Manufacturer / brand" /></label>
                  <label><span className={labelClass}>Model / part number</span><input className={inputClass} value={item.model} onChange={(event) => updateLineItem(item.id, "model", event.target.value)} placeholder="Model or part number" /></label>
                  <label className="sm:col-span-2"><span className={labelClass}>Description / tag</span><input className={inputClass} value={item.description} onChange={(event) => updateLineItem(item.id, "description", event.target.value)} placeholder="Gate valve, 8 in, Class 300..." /></label>
                  <label><span className={labelClass}>Connection type</span><input className={inputClass} value={item.connectionType} onChange={(event) => updateLineItem(item.id, "connectionType", event.target.value)} placeholder="Flanged, BW, threaded..." /></label>
                  <label><span className={labelClass}>Operating pressure rating</span><input className={inputClass} value={item.pressureRating} onChange={(event) => updateLineItem(item.id, "pressureRating", event.target.value)} placeholder="e.g. Class 300 / 50 bar" /></label>
                  <label><span className={labelClass}>Temperature rating</span><input className={inputClass} value={item.temperatureRating} onChange={(event) => updateLineItem(item.id, "temperatureRating", event.target.value)} placeholder="e.g. -20 to 180 °C" /></label>
                  <label><span className={labelClass}>Accessories</span><input className={inputClass} value={item.accessories} onChange={(event) => updateLineItem(item.id, "accessories", event.target.value)} placeholder="Actuator, limit switches..." /></label>
                  <label><span className={labelClass}>Quantity</span><input className={inputClass} inputMode="decimal" value={item.quantity} onChange={(event) => updateLineItem(item.id, "quantity", event.target.value)} placeholder="1" /></label>
                  <label><span className={labelClass}>Unit</span><input className={inputClass} value={item.unit} onChange={(event) => updateLineItem(item.id, "unit", event.target.value)} placeholder="EA" /></label>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className={cardClass}>
          <div className="flex items-start justify-between gap-3">
            <CardHeading number="C" title="Technical requirements checklist" />
            <button
              type="button"
              className={secondaryButton}
              onClick={() => updateDraft("requirements", [...draft.requirements, { id: makeId(), text: "", checked: true }])}
            >
              + Add requirement
            </button>
          </div>
          <div className="mt-5 space-y-2.5">
            {draft.requirements.map((requirement) => (
              <div key={requirement.id} className="flex items-start gap-3 rounded-lg border border-ink-700/70 bg-ink-950/35 p-3">
                <input
                  type="checkbox"
                  checked={requirement.checked}
                  onChange={(event) => updateRequirement(requirement.id, { checked: event.target.checked })}
                  className="mt-2 h-4 w-4 shrink-0 accent-[var(--color-rose)]"
                  aria-label="Include requirement in email"
                />
                <input
                  className={`${inputClass} flex-1`}
                  value={requirement.text}
                  onChange={(event) => updateRequirement(requirement.id, { text: event.target.value })}
                  placeholder="Add a tender requirement or clause"
                />
                <button type="button" className="mt-2 font-mono text-xs text-paper-200/45 hover:text-danger" onClick={() => updateDraft("requirements", draft.requirements.filter((item) => item.id !== requirement.id))} aria-label="Remove requirement">×</button>
              </div>
            ))}
          </div>
        </section>

        <section className={cardClass}>
          <CardHeading number="D" title="Attachments package manager" />
          <p className="mt-2 font-sans text-xs leading-relaxed text-paper-200/65">
            {job
              ? "Select generated/source documents or add files to this JobList draft. Outlook cannot attach files through a mailto link; download the ZIP and add it manually."
              : "Files remain in this browser session until you package them. Outlook cannot attach files through a mailto link; download the ZIP and add it manually."}
          </p>
          <label
            className={`mt-4 flex min-h-36 cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed px-5 py-6 text-center transition ${
              dragging ? "border-red bg-red/10" : "border-ink-600 bg-ink-950/30 hover:border-red/50 hover:bg-ink-950/55"
            }`}
            onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              void collectFilesFromDrop(event.dataTransfer)
                .then((files) => addFiles(files))
                .catch((cause: unknown) => {
                  setError(cause instanceof Error
                    ? `Could not read the dropped files: ${cause.message}`
                    : "Could not read the dropped files.");
                });
            }}
          >
            <span className="mb-2 flex h-10 w-10 items-center justify-center rounded-xl border border-ink-700 bg-ink-800 text-red">
              <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 16V4m0 0L7 9m5-5 5 5" /><path d="M5 14v5a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5" />
              </svg>
            </span>
            <span className="font-mono text-xs text-paper-50">Drop files here or click to browse</span>
            <span className="mt-1 font-mono text-[9px] text-paper-200/50">PDF · XLSX · DOCX · RTF</span>
            <input
              type="file"
              multiple
              accept=".pdf,.xlsx,.docx,.rtf"
              className="sr-only"
              onChange={(event) => {
                void addFiles(Array.from(event.target.files ?? []));
                event.target.value = "";
              }}
              disabled={saving}
            />
          </label>
          <div className="mt-3 flex items-center gap-3">
            <input
              ref={folderInputRef}
              type="file"
              multiple
              // @ts-expect-error non-standard directory attributes, supported in Chromium
              webkitdirectory=""
              directory=""
              accept=".pdf,.xlsx,.docx,.rtf"
              className="sr-only"
              onChange={(event) => {
                void addFiles(Array.from(event.target.files ?? []));
                event.target.value = "";
              }}
              disabled={saving}
            />
            <button
              type="button"
              className={secondaryButton}
              onClick={() => folderInputRef.current?.click()}
              disabled={saving}
            >
              Select ITB folder
            </button>
            <span className="font-mono text-[9px] text-paper-200/50">
              File addresses are extracted automatically when available.
            </span>
          </div>
          <div className="mt-4 space-y-2">
            {jobAttachments.map((attachment) => (
              <label key={attachment.id} className="flex items-center gap-3 rounded-lg border border-ink-700/80 bg-ink-950/40 px-3 py-2.5">
                <input
                  type="checkbox"
                  checked={draft.selectedAttachments.includes(attachment.id)}
                  onChange={(event) => updateDraft(
                    "selectedAttachments",
                    event.target.checked
                      ? [...new Set([...draft.selectedAttachments, attachment.id])]
                      : draft.selectedAttachments.filter((id) => id !== attachment.id),
                  )}
                  className="h-4 w-4 accent-[var(--color-teal)]"
                />
                <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-paper-200/85">{attachment.name}</span>
                <span className="font-mono text-[9px] uppercase text-paper-200/45">{attachment.kind}</span>
              </label>
            ))}
            {!job && attachments.map((attachment) => (
              <div key={attachment.id} className="flex items-center gap-3 rounded-lg border border-ink-700/80 bg-ink-950/40 px-3 py-2.5">
                <input
                  type="checkbox"
                  checked={attachment.selected}
                  onChange={(event) => setAttachments((current) => current.map((item) => item.id === attachment.id ? { ...item, selected: event.target.checked } : item))}
                  className="h-4 w-4 accent-[var(--color-teal)]"
                  aria-label={`Select ${attachment.file.name} for the ZIP`}
                />
                <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-paper-200/85">{attachment.file.name}</span>
                <span className="shrink-0 font-mono text-[9px] text-paper-200/45">{(attachment.file.size / 1024).toFixed(0)} KB</span>
                <button type="button" onClick={() => setAttachments((current) => current.filter((item) => item.id !== attachment.id))} className="font-mono text-xs text-paper-200/45 hover:text-danger" aria-label={`Remove ${attachment.file.name}`}>×</button>
              </div>
            ))}
            {!job && !attachments.length && <p className="font-mono text-[10px] text-paper-200/50">No files selected.</p>}
            {job && !jobAttachments.length && <p className="font-mono text-[10px] text-paper-200/50">No generated or source files available for this run.</p>}
          </div>
          <button type="button" className={`${secondaryButton} mt-4 w-full`} disabled={!hasSelectedAttachments || packaging || saving} onClick={() => void downloadAttachments()}>
            {packaging ? "PACKAGING…" : "Download Selected Attachments (.zip)"}
          </button>
        </section>

      </div>

      <div className="space-y-4">
        <div className={cardClass}>
          <label className="block max-w-lg">
            <span className={labelClass}>Select Format Preset</span>
            <select className={inputClass} value={draft.format} onChange={(event) => selectFormat(event.target.value as TemplateFormat)}>
              <option value="formal">Formal RFQ (Sales Team - Default)</option>
              <option value="custom">Custom Template (User Editable)</option>
            </select>
          </label>
          {draft.format === "custom" && (
            <div className="mt-5 border-t border-ink-700/80 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-mono text-xs font-semibold uppercase tracking-wide text-paper-50">Custom template source</h2>
                  <p className="mt-1 font-sans text-xs text-paper-200/60">Edit the saved layout. Supported tags are replaced in the live preview.</p>
                </div>
                <button type="button" className={secondaryButton} onClick={saveCustomFormat}>Save Custom Format</button>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                {["{ITEM_NAME}", "{MANUFACTURER}", "{MODEL}", "{QTY}", "{DELIVERY_ADDRESS}"].map((tag) => (
                  <button key={tag} type="button" className="rounded-md border border-ink-700 bg-ink-950/60 px-2 py-1.5 font-mono text-[9px] text-teal transition hover:border-teal/50" onClick={() => insertCustomTag(tag)}>
                    + {tag}
                  </button>
                ))}
              </div>
              <textarea
                ref={customTemplateRef}
                className={`${inputClass} mt-3 min-h-48 resize-y font-mono text-xs leading-relaxed`}
                value={customTemplate}
                onChange={(event) => updateCustomTemplate(event.target.value)}
                aria-label="Custom email template"
              />
            </div>
          )}
        </div>

        <section className={cardClass}>
          <CardHeading number="OUTPUT" title="Live Draft Preview" />
          <div className="mt-5 flex min-w-0 items-center justify-between gap-4 rounded-xl border border-ink-700/80 bg-ink-950/40 px-4 py-2">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <button
                type="button"
                role="switch"
                aria-checked={autoBccEnabled}
                aria-label="Auto-add relevant companies by tags"
                onClick={toggleAutoBcc}
                className={`relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200 ease-in-out ${autoBccEnabled ? "bg-[#9E0000]" : "bg-ink-600"}`}
              >
                <span className={`absolute top-1 h-4 w-4 rounded-full bg-white transition-transform duration-200 ease-in-out ${autoBccEnabled ? "translate-x-6" : "translate-x-1"}`} />
              </button>
              <span className="min-w-0 truncate font-mono text-[10px] font-semibold uppercase tracking-wide text-paper-50">
                Auto-add relevant companies by tags
              </span>
            </div>
            {autoBccEnabled && (
              <span className="shrink-0 whitespace-nowrap rounded-full border border-teal/30 bg-teal/5 px-2 py-1 text-right font-mono text-[8px] text-teal sm:px-3 sm:text-[9px]">
                {directoryLoading
                  ? "Matching contractor directory…"
                  : `✓ ${autoMatchedSuppliers.length} contractors auto-matched by tags`}
              </span>
            )}
          </div>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <label><span className={labelClass}>To / recipient email</span><input type="email" className={inputClass} value={draft.to} onChange={(event) => updateDraft("to", event.target.value)} placeholder="supplier@example.com" /></label>
            <label><span className={labelClass}>CC</span><input className={inputClass} value={draft.cc} onChange={(event) => updateDraft("cc", event.target.value)} placeholder="Optional" /></label>
            <div>
              <div className="mb-1.5 flex items-center justify-between gap-3">
                <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-paper-200/70">BCC</span>
                <button
                  type="button"
                  onClick={clearAllBccRecipients}
                  disabled={!effectiveBcc.trim() && !bccInput.trim()}
                  className="font-mono text-[9px] font-semibold uppercase tracking-wide text-paper-200/60 transition hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Clear All
                </button>
              </div>
              <div
                role="group"
                aria-label="BCC recipients"
                aria-describedby="bcc-mode-help"
                className="flex min-h-[44px] flex-wrap items-center gap-1.5 rounded-lg border border-[#4A4A4A]/40 bg-[#19191C] p-2"
              >
                {autoBccEnabled && autoMatchedSuppliers.slice(0, 3).map((match) => (
                  renderAutoMatchedSupplier(match)
                ))}
                {autoBccEnabled && autoMatchedSuppliers.length > 3 && (
                  <div
                    aria-hidden={!bccExpanded}
                    className={`grid basis-full min-w-0 transition-[grid-template-rows] duration-300 ease-in-out ${
                      bccExpanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
                    }`}
                  >
                    <div className="min-h-0 overflow-hidden">
                      <div className="flex flex-wrap gap-1.5 py-0.5">
                        {autoMatchedSuppliers.slice(3).map((match) => (
                          renderAutoMatchedSupplier(match, bccExpanded)
                        ))}
                      </div>
                    </div>
                  </div>
                )}
                {autoBccEnabled && autoMatchedSuppliers.length > 3 && (
                  <button
                    type="button"
                    aria-expanded={bccExpanded}
                    onClick={() => setBccExpanded((expanded) => !expanded)}
                    className="rounded-md px-2 py-1 font-mono text-[10px] text-paper-200/75 transition hover:bg-white/5 hover:text-white"
                  >
                    {bccExpanded
                      ? "Show less"
                      : `+${autoMatchedSuppliers.length - 3} more suppliers`}
                  </button>
                )}
                {manualBccRecipients.map((email) => (
                  <span
                    key={email.toLowerCase()}
                    title={email}
                    className="flex max-w-full items-center gap-1.5 rounded-md border border-[#9E0000]/60 bg-[#4D0000]/50 px-2.5 py-1 font-mono text-xs text-white"
                  >
                    <span className="max-w-56 truncate">{email}</span>
                    <button
                      type="button"
                      aria-label={`Remove ${email} from BCC`}
                      onClick={() => removeManualBccRecipient(email)}
                      className="shrink-0 text-white/70 transition hover:text-white"
                    >
                      ×
                    </button>
                  </span>
                ))}
                {!autoBccEnabled && (
                  <input
                    type="text"
                    value={bccInput}
                    onChange={(event) => {
                      const parts = event.target.value.split(/[;,\n]+/);
                      if (parts.length > 1) {
                        const invalid = commitBccRecipients(parts.slice(0, -1).join("; "));
                        setBccInput([invalid, parts[parts.length - 1].trim()].filter(Boolean).join("; "));
                      } else {
                        setBccInput(event.target.value);
                      }
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === ";" || event.key === ",") {
                        event.preventDefault();
                        setBccInput(commitBccRecipients(bccInput));
                      }
                    }}
                    aria-label="Add BCC recipient"
                    placeholder={manualBccRecipients.length ? "Add recipient…" : "Add email address…"}
                    className="min-w-[140px] flex-1 border-0 bg-transparent px-1 py-1 font-mono text-xs text-white outline-none placeholder:text-paper-200/35"
                  />
                )}
                {autoBccEnabled && !autoMatchedSuppliers.length && !manualBccRecipients.length && (
                  <span className="px-1 font-mono text-[10px] text-paper-200/45">
                    {directoryLoading ? "Matching suppliers…" : "No matching suppliers yet."}
                  </span>
                )}
              </div>
              <p id="bcc-mode-help" className="mt-1.5 font-mono text-[9px] text-paper-200/50">
                ℹ Auto-matched by specification tags.{" "}
                {autoBccEnabled
                  ? "Toggle switch above to edit manually."
                  : "Manual mode is active; toggle above to resume tag matching."}
              </p>
            </div>
            <label className="sm:col-span-2"><span className={labelClass}>Subject</span><input className={inputClass} value={draft.subject} onChange={(event) => updateDraft("subject", event.target.value)} placeholder="Email subject" /></label>
            <label className="sm:col-span-2"><span className={labelClass}>Email body — editable before sending</span><textarea className={`${inputClass} min-h-[340px] resize-y font-mono text-xs leading-relaxed`} value={draft.body} onChange={(event) => updateDraft("body", event.target.value)} placeholder="Choose a format preset to populate the draft." /></label>
          </div>
        </section>

      </div>

      <div className="sticky bottom-3 z-20 rounded-2xl border border-ink-700/90 bg-ink-950/95 p-3 shadow-2xl backdrop-blur-xl sm:p-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <button type="button" className={secondaryButton} onClick={regenerateEmail}>Regenerate Email</button>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="inline-flex items-center justify-center rounded-lg bg-[#9E0000] px-4 py-2.5 font-mono text-[10px] font-bold uppercase tracking-wide text-white transition hover:bg-[#b20a0a] disabled:opacity-50" onClick={() => void saveDraft()} disabled={saving}>{saving ? "SAVING…" : "Save Draft"}</button>
            <button type="button" className={secondaryButton} onClick={() => void copyEmail()}>Copy Email Text</button>
            <button type="button" className={secondaryButton} onClick={downloadDraft}>Download Draft (.txt)</button>
            <button type="button" className="inline-flex items-center justify-center rounded-lg border border-teal/40 px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-wide text-teal transition hover:bg-teal/10" onClick={openInEmail}>Open in Email (Outlook)</button>
            <button type="button" className={secondaryButton} disabled={!hasSelectedAttachments || packaging || saving} onClick={() => void downloadAttachments()}>
              {packaging ? "PACKAGING…" : "Download Selected Attachments (.zip)"}
            </button>
          </div>
        </div>
        <p className="mt-2 font-mono text-[9px] text-paper-200/45">
          {job
            ? "Email text is sanitized before copy, download, and launch. Attachments are stored with this JobList run and are never sent automatically."
            : "Email text is sanitized before copy, download, and launch. Physical attachments must be added from the downloaded package."}
        </p>
      </div>
    </div>
  );
}

function CardHeading({ number, title }: { number: string; title: string }) {
  return (
    <div className="flex items-start gap-3">
      <span className="rounded-md border border-red/30 bg-red/5 px-2 py-1 font-mono text-[9px] font-semibold tracking-widest text-red">{number}</span>
      <h2 className="pt-0.5 font-mono text-sm font-semibold uppercase tracking-wide text-paper-50">{title}</h2>
    </div>
  );
}
