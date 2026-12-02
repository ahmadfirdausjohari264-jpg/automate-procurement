import { useCallback, useEffect, useRef, useState } from "react";
import {
  analyzeVSmartDocuments,
  createVSmartCase,
  getAiSettings,
  listVSmartCases,
  parseVSmartDocuments,
  updateVSmartCase,
  validateVSmartCase,
} from "../api";
import type {
  AiSettings,
  VSmartAiAnalysisResult,
  VSmartBid,
  VSmartCase,
  VSmartComposerHandoff,
  VSmartDocumentParseResult,
} from "../types";
import VSmartDocumentDropZone from "./VSmartDocumentDropZone";

type ValveInputs = {
  itemTag: string;
  fluid: string;
  designTemperatureMin: string;
  designTemperatureMax: string;
  operatingTemperature: string;
  temperatureUnit: "" | "°C" | "°F";
  designPressure: string;
  operatingPressure: string;
  h2sPartialPressure: string;
  h2sPressureUnit: "" | "bar" | "kPa" | "psi";
  pressureUnit: "" | "bar(g)" | "kPa(g)" | "psi(g)";
  pipeSize: string;
  lineClass: string;
  pressureClass: string;
  lineVelocity: string;
  designStandard: string;
  endConnection: string;
  requestedMaterial: string;
  requestedTrim: string;
  flowRate: string;
  flowUnit: "" | "m³/h" | "L/s" | "GPM";
  specificGravity: string;
  pressureDrop: string;
  service: string;
  quantity: string;
  sour: boolean;
  requirements: string;
};

const initialInputs: ValveInputs = {
  itemTag: "",
  fluid: "",
  designTemperatureMin: "",
  designTemperatureMax: "",
  operatingTemperature: "",
  temperatureUnit: "",
  designPressure: "",
  operatingPressure: "",
  h2sPartialPressure: "",
  h2sPressureUnit: "",
  pressureUnit: "",
  pipeSize: "",
  lineClass: "",
  pressureClass: "",
  lineVelocity: "",
  designStandard: "",
  endConnection: "",
  requestedMaterial: "",
  requestedTrim: "",
  flowRate: "",
  flowUnit: "",
  specificGravity: "",
  pressureDrop: "",
  service: "",
  quantity: "1",
  sour: false,
  requirements: "",
};

const defaultWeights = {
  technical: 40,
  price: 30,
  lead_time: 20,
  capability: 10,
};

const initialBid = (): VSmartBid => ({
  vendor: "",
  currency: "",
  price: "",
  lead_weeks: "",
  technical_score: "",
  capability_score: "",
  mandatory_gates: {
    technical: "pending",
    certifications: "pending",
    commercial: "pending",
  },
  evidence_note: "",
});

const panelClass = "glass-card rounded-2xl border border-ink-700 bg-ink-900/70 p-5";
const fieldClass = "w-full rounded-lg border border-ink-700 bg-ink-950/70 px-3 py-2 font-sans text-sm text-paper-50 placeholder:text-paper-200/40 focus:border-rose focus:outline-none";
const labelClass = "functional-label mb-1.5 block font-mono text-[10px] uppercase tracking-wide text-paper-200/75";
const buttonClass = "rounded-lg border border-ink-700 px-3 py-2 font-mono text-[10px] text-paper-200/90 transition hover:border-rose/50 hover:text-paper-50 disabled:cursor-not-allowed disabled:opacity-50";
const TEMPORARY_CASE_SESSION_KEY = "vsmart-unsaved-case-marker";
const WIZARD_STEPS = [
  "Upload Documents",
  "AI Analysis & Learning Insights",
  "Recommended Valve & Equivalents",
] as const;

function positiveNumber(value: string): number | null {
  if (!value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function formatWithUnit(value: string, unit: string): string {
  if (!value) return "Not supplied";
  return `${value} ${unit || "[unit required]"}`;
}

function validateInputs(inputs: ValveInputs): string[] {
  const errors: string[] = [];
  for (const [key, label] of [
    ["itemTag", "Item tag or valve ID"],
    ["fluid", "Process fluid and composition"],
    ["pipeSize", "Pipe size"],
    ["service", "Valve duty"],
    ["designStandard", "Governing design standard and edition"],
    ["endConnection", "End connection and facing"],
  ] as const) {
    if (!inputs[key].trim()) errors.push(`${label} is required.`);
  }

  const designPressure = positiveNumber(inputs.designPressure);
  const operatingPressure = positiveNumber(inputs.operatingPressure);
  if (designPressure === null) errors.push("Design pressure must be a positive number.");
  if (operatingPressure === null) errors.push("Operating pressure must be a positive number.");
  if (!inputs.pressureUnit) errors.push("Select a pressure unit before review.");
  if (designPressure !== null && operatingPressure !== null && designPressure < operatingPressure) {
    errors.push("Design pressure must not be lower than operating pressure.");
  }

  const designMin = Number(inputs.designTemperatureMin);
  const designMax = Number(inputs.designTemperatureMax);
  const operatingTemp = Number(inputs.operatingTemperature);
  if (!inputs.designTemperatureMin.trim() || !Number.isFinite(designMin)) errors.push("Minimum design temperature is required.");
  if (!inputs.designTemperatureMax.trim() || !Number.isFinite(designMax)) errors.push("Maximum design temperature is required.");
  if (!inputs.operatingTemperature.trim() || !Number.isFinite(operatingTemp)) errors.push("Operating temperature is required.");
  if (!inputs.temperatureUnit) errors.push("Select a temperature unit before review.");
  if (Number.isFinite(designMin) && Number.isFinite(designMax) && designMin > designMax) {
    errors.push("Minimum design temperature must not exceed maximum design temperature.");
  }
  if (
    Number.isFinite(designMin) &&
    Number.isFinite(designMax) &&
    Number.isFinite(operatingTemp) &&
    (operatingTemp < designMin || operatingTemp > designMax)
  ) {
    errors.push("Operating temperature must fall within the specified design temperature range.");
  }

  const quantity = Number(inputs.quantity);
  if (!Number.isInteger(quantity) || quantity < 1) errors.push("Quantity must be a whole number greater than zero.");
  if (inputs.sour && positiveNumber(inputs.h2sPartialPressure) === null) {
    errors.push("Sour service is selected: enter a positive H₂S partial pressure.");
  }
  if (inputs.sour && !inputs.h2sPressureUnit) {
    errors.push("Select the H₂S partial-pressure unit.");
  }
  if ([inputs.flowRate, inputs.specificGravity, inputs.pressureDrop].some((value) => value.trim())) {
    if (positiveNumber(inputs.flowRate) === null) errors.push("Enter a positive flow rate for preliminary sizing.");
    if (positiveNumber(inputs.specificGravity) === null) errors.push("Enter a positive specific gravity for preliminary liquid sizing.");
    if (positiveNumber(inputs.pressureDrop) === null) errors.push("Enter a positive allowable pressure drop for preliminary sizing.");
    if (inputs.flowRate.trim() && !inputs.flowUnit) errors.push("Select the flow-rate unit.");
  }
  return errors;
}

function buildRfq(inputs: ValveInputs): string {
  return [
    `ITEM TAG: ${inputs.itemTag || "[required]"}    QUANTITY: ${inputs.quantity || "[required]"}`,
    `SERVICE: ${inputs.service}`,
    `PROCESS FLUID: ${inputs.fluid || "[fluid and composition]"}`,
    `DESIGN STANDARD / EDITION: ${inputs.designStandard || "[engineering confirmation required]"}`,
    `DESIGN PRESSURE: ${inputs.designPressure || "[required]"} ${inputs.pressureUnit || "[unit required]"}`,
    `OPERATING PRESSURE: ${inputs.operatingPressure || "[required]"} ${inputs.pressureUnit || "[unit required]"}`,
    `DESIGN TEMPERATURE RANGE: ${inputs.designTemperatureMin || "[required]"} to ${inputs.designTemperatureMax || "[required]"} ${inputs.temperatureUnit || "[unit required]"}`,
    `OPERATING TEMPERATURE: ${inputs.operatingTemperature || "[required]"} ${inputs.temperatureUnit || "[unit required]"}`,
    `PIPE SIZE: ${inputs.pipeSize || "[NPS / DN]"}`,
    `PIPING LINE CLASS: ${inputs.lineClass || "[engineering confirmation required]"}`,
    `PRESSURE CLASS / RATING: ${inputs.pressureClass || "[engineering confirmation required]"}`,
    `END CONNECTION: ${inputs.endConnection || "[engineering confirmation required]"}`,
    `REQUESTED BODY MATERIAL: ${inputs.requestedMaterial || "[vendor proposal / engineering review]"}`,
    `REQUESTED TRIM: ${inputs.requestedTrim || "[vendor proposal / engineering review]"}`,
    `FLOW RATE: ${inputs.flowRate ? `${inputs.flowRate} ${inputs.flowUnit || "[unit required]"}` : "[not supplied]"}`,
    `LINE VELOCITY: ${inputs.lineVelocity || "[not supplied]"}`,
    `SPECIFIC GRAVITY: ${inputs.specificGravity || "[not supplied]"}`,
    `ALLOWABLE PRESSURE DROP: ${inputs.pressureDrop ? `${inputs.pressureDrop} ${inputs.pressureUnit || "[unit required]"}` : "[not supplied]"}`,
    `SOUR SERVICE: ${inputs.sour ? `YES — H₂S partial pressure ${inputs.h2sPartialPressure || "[required]"} ${inputs.h2sPressureUnit || "[unit required]"}` : "Not indicated; confirm applicability"}`,
    `SPECIAL REQUIREMENTS: ${inputs.requirements || "[list project requirements]"}`,
    "",
    "VALVE AND DESIGN BASIS",
    "- Valve family and sizing: vendor proposal and engineering review required.",
    "- Vendor to provide certified pressure-temperature rating, Cv, flow curve, sizing assumptions, and deviations.",
    "- Vendor to propose body, trim, seat, stem, bolting, and applicable certificates for engineering review.",
    "- Request API 598 / ISO 5208, fire-safe and fugitive-emission documentation where required by the project.",
    "",
    "VENDOR SUBMITTALS",
    "- GA drawing, face-to-face dimensions, dry weight, materials list, and actuator torque.",
    "- Material certificates, inspection/test plan, NDE scope, and applicable compliance certificates.",
    "- Unit and total price, currency, Incoterms 2020, payment terms, lead time, warranty, validity, and exceptions.",
    "",
    "DRAFT ONLY: no pressure-class rating, standards compliance, trim selection, or Cv calculation is performed by this input check. Engineering approval and vendor-certified data are required.",
  ].join("\n");
}

export default function VSmart({
  onUseInComposer,
}: {
  onUseInComposer: (spec: VSmartComposerHandoff) => void;
}) {
  const [wizardStep, setWizardStep] = useState<1 | 2 | 3>(1);
  const [cases, setCases] = useState<VSmartCase[]>([]);
  const [activeCase, setActiveCase] = useState<VSmartCase | null>(null);
  const [isPersisted, setIsPersisted] = useState(false);
  const [inputs, setInputs] = useState<ValveInputs>(initialInputs);
  const [rfqText, setRfqText] = useState(buildRfq(initialInputs));
  const [bids, setBids] = useState<VSmartBid[]>([initialBid()]);
  const [weights, setWeights] = useState(defaultWeights);
  const [generated, setGenerated] = useState(false);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [documentParsing, setDocumentParsing] = useState(false);
  const [documentResults, setDocumentResults] = useState<VSmartDocumentParseResult["files"]>([]);
  const [documentSuggestions, setDocumentSuggestions] = useState<Record<string, string>>({});
  const [documentConflicts, setDocumentConflicts] = useState<string[]>([]);
  const [pendingAiFiles, setPendingAiFiles] = useState<File[]>([]);
  const [aiConsentChecked, setAiConsentChecked] = useState(false);
  const [aiAnalysis, setAiAnalysis] = useState<VSmartAiAnalysisResult | null>(null);
  const [aiAnalyzing, setAiAnalyzing] = useState(false);
  const [aiSettings, setAiSettings] = useState<AiSettings | null>(null);
  const [aiSettingsError, setAiSettingsError] = useState("");
  const [engineeringReviewConfirmed, setEngineeringReviewConfirmed] = useState(false);
  const inputsRef = useRef<ValveInputs>({ ...initialInputs });

  const adoptCase = useCallback((record: VSmartCase) => {
    const restoredInputs = { ...initialInputs, ...record.inputs } as ValveInputs;
    setActiveCase(record);
    setIsPersisted(true);
    setCases((current) => [record, ...current.filter((item) => item.id !== record.id)]);
    inputsRef.current = restoredInputs;
    setInputs(restoredInputs);
    setRfqText(record.rfq_text || buildRfq(restoredInputs));
    setBids(record.bids?.length ? record.bids : [initialBid()]);
    setWeights({ ...defaultWeights, ...record.weights });
    setGenerated(false);
    setValidationErrors([]);
  }, []);

  useEffect(() => {
    const removeTemporaryMarker = () => {
      try {
        window.sessionStorage.removeItem(TEMPORARY_CASE_SESSION_KEY);
      } catch (cause) {
        console.error("Could not clear the V-SMART temporary-case marker.", cause);
      }
    };
    const onBeforeUnload = () => {
      if (!isPersisted) removeTemporaryMarker();
    };
    try {
      if (isPersisted) removeTemporaryMarker();
      else window.sessionStorage.setItem(TEMPORARY_CASE_SESSION_KEY, "1");
    } catch (cause) {
      setError(cause instanceof Error
        ? `Could not manage temporary-case session state: ${cause.message}`
        : "Could not manage temporary-case session state.");
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      if (!isPersisted) removeTemporaryMarker();
    };
  }, [isPersisted]);

  useEffect(() => {
    let cancelled = false;
    listVSmartCases()
      .then((records) => {
        if (cancelled) return;
        setCases(records);
        if (records[0]) adoptCase(records[0]);
      })
      .catch((cause) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [adoptCase]);

  useEffect(() => {
    let cancelled = false;
    getAiSettings()
      .then((settings) => {
        if (!cancelled) setAiSettings(settings);
      })
      .catch((cause) => {
        if (!cancelled) {
          setAiSettingsError(cause instanceof Error
            ? cause.message
            : "Could not load the configured AI provider.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const updateInput = <K extends keyof ValveInputs>(key: K, value: ValveInputs[K]) => {
    const next = { ...inputsRef.current, [key]: value };
    inputsRef.current = next;
    setInputs(next);
    setRfqText(buildRfq(next));
    setActiveCase((current) => current
      ? { ...current, rfq_reviewed: { reviewed: false }, evaluation: null, decision: null }
      : current);
    setGenerated(false);
    setValidationErrors([]);
    setEngineeringReviewConfirmed(false);
    setNotice("");
  };

  const parseDocuments = async (files: File[]) => {
    setPendingAiFiles(files);
    setAiConsentChecked(false);
    setAiAnalysis(null);
    setEngineeringReviewConfirmed(false);
    setDocumentParsing(true);
    setError("");
    setNotice("");
    try {
      const result = await parseVSmartDocuments(files);
      setDocumentResults(result.files);
      setDocumentSuggestions(result.suggested_inputs);
      setDocumentConflicts(result.conflicts);

      const next = { ...inputsRef.current };
      const filledFields: string[] = [];
      for (const [rawKey, value] of Object.entries(result.suggested_inputs)) {
        const key = rawKey as keyof ValveInputs;
        const currentValue = next[key];
        if (typeof currentValue === "string" && !currentValue.trim() && value.trim()) {
          Object.assign(next, { [key]: value });
          filledFields.push(key);
        }
      }
      if (filledFields.length) {
        inputsRef.current = next;
        setInputs(next);
        setRfqText(buildRfq(next));
        setActiveCase((current) => current
          ? { ...current, rfq_reviewed: { reviewed: false }, evaluation: null, decision: null }
          : current);
        setGenerated(false);
        setValidationErrors([]);
      }
      setNotice(filledFields.length
        ? `Extracted suggestions for ${filledFields.join(", ")}. Only blank fields were pre-filled; review each value.`
        : "Documents processed. No blank case fields could be safely pre-filled.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setDocumentParsing(false);
    }
  };

  const analyzeDocumentsWithAi = async () => {
    if (!pendingAiFiles.length) {
      setError("Select documents before starting AI analysis.");
      return;
    }
    if (!aiConsentChecked) {
      setError("Confirm external AI processing for this upload batch before continuing.");
      return;
    }
    setAiAnalyzing(true);
    setError("");
    setNotice("");
    try {
      const result = await analyzeVSmartDocuments(pendingAiFiles, true);
      setAiAnalysis(result);
      setPendingAiFiles([]);
      setAiConsentChecked(false);
      setNotice(`Document extraction completed with ${result.provider}. Review each value and its evidence before use.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setAiAnalyzing(false);
    }
  };

  const applyAiExtractedFields = () => {
    if (!aiAnalysis) return;
    const next = { ...inputsRef.current };
    const filledFields: string[] = [];
    for (const [rawKey, field] of Object.entries(aiAnalysis.fields)) {
      if (!(rawKey in next) || rawKey === "sour") continue;
      const key = rawKey as keyof ValveInputs;
      const currentValue = next[key];
      if (typeof currentValue === "string" && !currentValue.trim() && field.value.trim()) {
        Object.assign(next, { [key]: field.value });
        filledFields.push(key);
      }
    }
    if (filledFields.length) {
      inputsRef.current = next;
      setInputs(next);
      setRfqText(buildRfq(next));
      setActiveCase((current) => current
        ? { ...current, rfq_reviewed: { reviewed: false }, evaluation: null, decision: null }
        : current);
      setGenerated(false);
      setValidationErrors([]);
      setEngineeringReviewConfirmed(false);
    }
    setNotice(filledFields.length
      ? `Applied extracted values to blank fields: ${filledFields.join(", ")}. Verify them against the cited source text.`
      : "No extracted values were applied because the matching fields are already populated.");
  };

  const useReviewedSpecInComposer = () => {
    if (!engineeringReviewConfirmed) {
      setError("Confirm that you reviewed these source values before adding them to the RFQ.");
      return;
    }
    setError("");
    const temperatureRange = inputs.designTemperatureMin && inputs.designTemperatureMax
      ? `${inputs.designTemperatureMin} to ${inputs.designTemperatureMax} ${inputs.temperatureUnit || "[unit required]"}`
      : "";
    const description = [
      `Valve duty: ${inputs.service || "Not specified"}`,
      `Process fluid / composition: ${inputs.fluid || "Not supplied"}`,
      `Pipe size: ${inputs.pipeSize || "Not supplied"}`,
      `Piping line class: ${inputs.lineClass || "Not supplied"}`,
      `Pressure class / rating: ${inputs.pressureClass || "Not supplied"}`,
      `Design pressure: ${inputs.designPressure ? `${inputs.designPressure} ${inputs.pressureUnit}` : "Not supplied"}`,
      `Operating pressure: ${inputs.operatingPressure ? `${inputs.operatingPressure} ${inputs.pressureUnit}` : "Not supplied"}`,
      `Design temperature range: ${temperatureRange || "Not supplied"}`,
      `Operating temperature: ${inputs.operatingTemperature ? `${inputs.operatingTemperature} ${inputs.temperatureUnit}` : "Not supplied"}`,
      `End connection / facing: ${inputs.endConnection || "Not supplied"}`,
      `Requested body material: ${inputs.requestedMaterial || "Not supplied"}`,
      `Requested trim: ${inputs.requestedTrim || "Not supplied"}`,
      `Governing standard / edition: ${inputs.designStandard || "Not supplied"}`,
      `Flow rate: ${inputs.flowRate ? `${inputs.flowRate} ${inputs.flowUnit}` : "Not supplied"}`,
      `Line velocity: ${inputs.lineVelocity || "Not supplied"}`,
      `Special requirements: ${inputs.requirements || "None supplied"}`,
      "Draft source values only. No sizing, rating, material, trim, or equivalent has been engineered or approved. Confirm with the project engineering authority before purchase.",
    ].join("\n");
    onUseInComposer({
      id: crypto.randomUUID(),
      itemTag: inputs.itemTag,
      description,
      connectionType: inputs.endConnection,
      pressureRating: inputs.pressureClass,
      temperatureRating: temperatureRange,
      quantity: inputs.quantity,
      unit: "PC",
    });
  };

  const hasUnsavedChanges = !activeCase || !isPersisted
    || JSON.stringify({ ...initialInputs, ...activeCase.inputs }) !== JSON.stringify(inputs)
    || activeCase.rfq_text !== rfqText
    || JSON.stringify(activeCase.bids?.length ? activeCase.bids : [initialBid()]) !== JSON.stringify(bids)
    || JSON.stringify({ ...defaultWeights, ...activeCase.weights }) !== JSON.stringify(weights);

  const saveCase = async (): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      let record: VSmartCase;
      if (activeCase && isPersisted) {
        record = activeCase;
      } else {
        record = await createVSmartCase({
          title: `${inputs.itemTag || "Valve procurement"} case`,
          inputs,
        });
      }

      const payload = {
        inputs: { ...inputs },
        rfq_text: rfqText,
        bids,
        weights,
      };
      const changed = !activeCase || !isPersisted
        || JSON.stringify(activeCase.inputs) !== JSON.stringify(payload.inputs)
        || activeCase.rfq_text !== payload.rfq_text
        || JSON.stringify(activeCase.bids) !== JSON.stringify(payload.bids)
        || JSON.stringify(activeCase.weights) !== JSON.stringify(payload.weights);
      if (changed) {
        record = await updateVSmartCase(record.id, payload);
      }
      adoptCase(record);
      setNotice("V-SMART case saved with an audit event.");
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setError(message);
    } finally {
      setBusy(false);
    }
  };

  const createCase = () => {
    const freshInputs = { ...initialInputs };
    setWizardStep(1);
    inputsRef.current = freshInputs;
    setActiveCase(null);
    setIsPersisted(false);
    setInputs(freshInputs);
    setRfqText(buildRfq(freshInputs));
    setBids([initialBid()]);
    setWeights({ ...defaultWeights });
    setGenerated(false);
    setValidationErrors([]);
    setDocumentResults([]);
    setDocumentSuggestions({});
    setDocumentConflicts([]);
    setPendingAiFiles([]);
    setAiConsentChecked(false);
    setAiAnalysis(null);
    setEngineeringReviewConfirmed(false);
    setError("");
    setNotice("New unsaved draft started. Save the case to keep it.");
  };

  const validatePackage = async () => {
    setError("");
    if (!activeCase || !isPersisted || hasUnsavedChanges) {
      const issues = validateInputs(inputs);
      setValidationErrors(issues);
      setGenerated(true);
      setNotice(issues.length
        ? "Local input checks found issues. Save the draft before recording validation."
        : "Local input checks passed. Save the draft before recording validation.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await validateVSmartCase(activeCase.id);
      adoptCase(result.case);
      setValidationErrors(result.issues);
      setGenerated(true);
      setNotice(result.issues.length
        ? "Input checks found issues. Resolve them before RFQ review."
        : "Basic input checks passed. This is not a standards-compliance or engineering approval.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const configuredAiProvider = aiSettings?.providers.find((provider) => provider.id === aiSettings.provider);
  const canUseAiAnalysis = Boolean(configuredAiProvider?.has_api_key);
  const hasSpecInputs = Boolean(
    inputs.itemTag || inputs.fluid || inputs.pipeSize || inputs.lineClass || inputs.pressureClass
    || inputs.designPressure || inputs.operatingPressure || inputs.requestedMaterial
    || inputs.requestedTrim || inputs.designStandard || inputs.endConnection
    || inputs.flowRate || inputs.lineVelocity || inputs.designTemperatureMin
    || inputs.designTemperatureMax || inputs.operatingTemperature,
  );
  const caseHasUnsavedChanges = !isPersisted || hasUnsavedChanges;

  return (
    <div className="space-y-5 pb-8 pt-6">
      <header className="pb-2">
        <p className="font-mono text-xs uppercase tracking-[0.3em] text-rose/80">Independent workspace / Valve engineering</p>
        <div className="mt-3 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-mono text-3xl font-semibold text-paper-50 sm:text-4xl">V-SMART</h1>
            <p className="mt-2 max-w-3xl font-sans text-sm text-paper-200/85">
              A guided document-to-RFQ assistant. Review extracted values with an engineer before procurement.
            </p>
          </div>
          <span className="approval-badge rounded-full border px-3 py-1 font-mono text-[10px] uppercase tracking-wide">
            Human approval required
          </span>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <select
            className={`${fieldClass} max-w-sm`}
            value={activeCase?.id ?? ""}
            disabled={busy || loading || documentParsing || aiAnalyzing}
            onChange={(event) => {
              if (!event.target.value) {
                createCase();
                return;
              }
              const record = cases.find((item) => item.id === event.target.value);
              if (record) adoptCase(record);
            }}
            aria-label="Select V-SMART case"
          >
            <option value="">Unsaved draft</option>
            {cases.map((record) => <option key={record.id} value={record.id}>{record.title} · {record.updated_at.slice(0, 10)}</option>)}
          </select>
          <button type="button" className={buttonClass} onClick={createCase} disabled={busy || loading || documentParsing || aiAnalyzing}>NEW CASE</button>
          <button type="button" className="rounded-lg bg-maroon px-3 py-2 font-mono text-[10px] font-semibold text-paper-50 hover:bg-maroon-light disabled:opacity-50" onClick={() => void saveCase()} disabled={busy || loading || documentParsing || aiAnalyzing}>{busy ? "SAVING…" : "SAVE CASE"}</button>
          <span className={`font-mono text-[9px] ${caseHasUnsavedChanges ? "unsaved-status font-semibold" : "text-emerald-400"}`}>
            {caseHasUnsavedChanges
              ? "UNSAVED DRAFT · Will be discarded if not saved"
              : `Saved ${activeCase?.updated_at.replace("T", " ")}`}
          </span>
        </div>
      </header>

      {loading && <p className="rounded-lg border border-ink-700 bg-ink-900/70 p-3 font-mono text-xs text-paper-200/75">Loading your saved V-SMART cases…</p>}
      {error && <p role="alert" className="rounded-lg border border-danger/40 bg-danger/5 p-3 font-mono text-xs text-danger">{error}</p>}
      {notice && <p role="status" className="rounded-lg border border-teal/30 bg-teal/5 px-3 py-2 font-mono text-xs text-teal">{notice}</p>}

      <nav className={panelClass} aria-label="V-SMART guided workflow">
        <div
          className="h-1.5 overflow-hidden rounded-full bg-ink-800"
          role="progressbar"
          aria-label="Guided workflow progress"
          aria-valuemin={1}
          aria-valuemax={3}
          aria-valuenow={wizardStep}
        >
          <div
            className="h-full rounded-full bg-emerald-500 transition-all"
            style={{ width: `${((wizardStep - 1) / 2) * 100}%` }}
          />
        </div>
        <ol className="mt-4 grid gap-2 sm:grid-cols-3">
          {WIZARD_STEPS.map((title, index) => {
            const step = (index + 1) as 1 | 2 | 3;
            const complete = step === 1
              ? documentResults.some((file) => file.status === "parsed")
              : step === 2
                ? Boolean(aiAnalysis) || Object.keys(documentSuggestions).length > 0
                : engineeringReviewConfirmed;
            return (
              <li key={title}>
                <button
                  type="button"
                  aria-current={wizardStep === step ? "step" : undefined}
                  onClick={() => setWizardStep(step)}
                  className={`flex w-full items-center gap-3 rounded-lg border px-3 py-3 text-left transition ${
                    wizardStep === step
                      ? "border-rose/60 bg-rose/10 text-paper-50"
                      : "border-ink-700 text-paper-200/70 hover:border-ink-600"
                  }`}
                >
                  <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full font-mono text-xs ${
                    complete ? "bg-emerald-500/15 text-emerald-300" : "bg-ink-800 text-paper-200/70"
                  }`}>
                    {complete ? "✓" : step}
                  </span>
                  <span className="font-mono text-[10px] uppercase leading-relaxed">{title}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </nav>

      <section className={wizardStep === 3 ? "hidden" : panelClass}>
        <div className="mb-4">
          <p className="font-mono text-[10px] uppercase tracking-wide text-rose/80">STEP {wizardStep} OF 3</p>
          <h2 className="mt-1 font-mono text-lg font-semibold">{WIZARD_STEPS[wizardStep - 1]}</h2>
        </div>
        {wizardStep === 1 && (
          <>
        <VSmartDocumentDropZone
          onFiles={(files) => void parseDocuments(files)}
          onError={setError}
          disabled={busy || documentParsing || aiAnalyzing}
        />
        <p className="mt-2 font-sans text-[10px] text-paper-200/55">
          Local text extraction does not send files to an AI provider. Uploaded files are temporary and are not saved with the case.
        </p>
        {documentResults.length > 0 && (
          <div className="mt-3 rounded-lg border border-ink-700 bg-ink-950/40 p-3">
            <ul className="space-y-1">
              {documentResults.map((file) => (
                <li key={file.filename} className="font-mono text-[10px] text-paper-200/75">
                  <span className={file.status === "parsed" ? "text-emerald-400" : "text-amber-300"}>
                    {file.status.replace("_", " ")}
                  </span>
                  {" · "}{file.filename}
                  {file.message && <span className="text-paper-200/55"> — {file.message}</span>}
                </li>
              ))}
            </ul>
            {Object.keys(documentSuggestions).length > 0 && (
              <p className="mt-2 font-mono text-[10px] text-paper-200/75">
                Suggestions found: {Object.entries(documentSuggestions).map(([field, value]) => `${field}: ${value}`).join(" · ")}
              </p>
            )}
            {documentConflicts.length > 0 && (
              <p className="mt-2 font-mono text-[10px] text-amber-300">
                Conflicting source values were not pre-filled for: {documentConflicts.join(", ")}.
              </p>
            )}
          </div>
        )}
            <div className="mt-4 flex justify-end">
              <button
                type="button"
                className="rounded-lg bg-maroon px-4 py-2.5 font-mono text-xs font-semibold text-paper-50 transition hover:bg-maroon-light disabled:opacity-50"
                onClick={() => setWizardStep(2)}
                disabled={documentParsing || aiAnalyzing}
              >
                CONTINUE TO ANALYSIS
              </button>
            </div>
          </>
        )}
        {wizardStep === 2 && (
          <>
        {pendingAiFiles.length > 0 && (
          <div className="mt-3 rounded-xl border border-amber-300/25 bg-amber-300/5 p-4">
            <p className="font-mono text-[10px] uppercase tracking-wide text-amber-200">
              Optional multimodal AI extraction
            </p>
            <p className="mt-2 font-sans text-xs leading-relaxed text-paper-200/80">
              This upload batch will be sent to {configuredAiProvider?.label || "your configured AI provider"} for document/image extraction. Files are held temporarily by this app and are not saved to the V-SMART case. Each batch requires a new confirmation.
            </p>
            {aiSettingsError && <p role="alert" className="mt-2 font-mono text-[10px] text-danger">{aiSettingsError}</p>}
            {!canUseAiAnalysis && (
              <p className="mt-2 font-mono text-[10px] text-amber-200/80">
                Add a personal API key for the selected provider in Settings before using AI extraction.
              </p>
            )}
            <label className="mt-3 flex items-start gap-2 font-sans text-xs text-paper-200/85">
              <input
                type="checkbox"
                checked={aiConsentChecked}
                onChange={(event) => setAiConsentChecked(event.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[var(--color-teal)]"
                disabled={!canUseAiAnalysis || aiAnalyzing}
              />
              <span>
                I authorize sending this upload batch to {configuredAiProvider?.label || "the configured AI provider"} for extraction only.
              </span>
            </label>
            <button
              type="button"
              onClick={() => void analyzeDocumentsWithAi()}
              disabled={!aiConsentChecked || !canUseAiAnalysis || aiAnalyzing}
              className="mt-3 rounded-lg border border-amber-300/30 px-3 py-2 font-mono text-[10px] font-semibold text-amber-100 transition hover:bg-amber-300/10 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {aiAnalyzing ? "ANALYZING DOCUMENTS…" : "ANALYZE THIS BATCH WITH AI"}
            </button>
          </div>
        )}
        {aiAnalysis && (
          <div className="mt-3 rounded-xl border border-ink-700 bg-ink-950/40 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-wide text-rose/80">
                  Unverified extraction · {aiAnalysis.provider}
                </p>
                <p className="mt-1 font-sans text-[10px] text-paper-200/60">
                  Values are suggestions from source documents, not engineering calculations or approvals.
                </p>
              </div>
              <button
                type="button"
                className={buttonClass}
                onClick={applyAiExtractedFields}
                disabled={Object.keys(aiAnalysis.fields).length === 0}
              >
                APPLY TO BLANK FIELDS
              </button>
            </div>
            {Object.entries(aiAnalysis.fields).length > 0 ? (
              <ul className="mt-3 space-y-3">
                {Object.entries(aiAnalysis.fields).map(([field, value]) => (
                  <li key={field} className="rounded-lg border border-ink-700/70 p-3">
                    <p className="font-mono text-[10px] text-paper-50">{field}: {value.value}</p>
                    <p className="mt-1 font-sans text-[10px] text-paper-200/70">Evidence: “{value.evidence}”</p>
                    <p className="mt-1 font-mono text-[9px] text-paper-200/50">Source: {value.source_file}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 font-sans text-xs text-paper-200/70">No explicit, evidence-backed valve values were extracted.</p>
            )}
            {aiAnalysis.warnings.map((warning, index) => (
              <p key={`${index}-${warning}`} className="mt-2 font-sans text-[10px] text-amber-200/80">{warning}</p>
            ))}
          </div>
        )}
            <div className="mt-4 grid gap-3 rounded-xl border border-ink-700 bg-ink-950/30 p-4 sm:grid-cols-2">
              <div>
                <h3 className="font-mono text-[10px] uppercase tracking-wide text-paper-50">Learn as you procure</h3>
                <p className="mt-1 font-sans text-xs text-paper-200/70">Select a guide for a plain-language explanation. These are definitions, not selection advice.</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <LearningTip term="ASME Class" explanation="A pressure-temperature rating designation used with a specific standard, material group, and temperature. The class number alone is not a working-pressure value." />
                <LearningTip term="NPS vs DN" explanation="NPS is a nominal pipe-size designation commonly used in inch-based systems; DN is a metric nominal designation. They are identifiers, not direct measurements of the pipe's exact inside diameter." />
                <LearningTip term="Sour service / NACE" explanation="Sour-service requirements address environments containing hydrogen sulfide that can affect material integrity. Applicability and material qualification depend on project conditions and require engineering review." />
                <LearningTip term="Trunnion vs floating" explanation="These describe different ways a ball valve's closure element is supported. Construction, size, pressure, torque, and service suitability must be checked against approved design data." />
              </div>
            </div>
            {documentResults.length > 0 && (
              <p className="mt-3 rounded-lg border border-ink-700 bg-ink-950/30 p-3 font-mono text-[10px] text-paper-200/70">
                Local document pass: {documentResults.map((file) => `${file.filename} (${file.status.replace("_", " ")})`).join(" · ")}
              </p>
            )}
            {Object.keys(documentSuggestions).length > 0 && (
              <p className="mt-3 rounded-lg border border-teal/20 bg-teal/5 p-3 font-mono text-[10px] text-paper-200/75">
                Label-based values found: {Object.entries(documentSuggestions).map(([field, value]) => `${field}: ${value}`).join(" · ")}
              </p>
            )}
            <details className="mt-4 rounded-xl border border-ink-700 bg-ink-950/25 p-4">
              <summary className="cursor-pointer font-mono text-[10px] uppercase tracking-wide text-paper-50">
                Review or edit extracted values
              </summary>
              <p className="mb-4 mt-2 font-sans text-xs text-paper-200/65">
                These fields are user/source values only. Blank values are not calculated or inferred.
              </p>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <label><span className={labelClass}>Item tag / valve ID</span><input className={fieldClass} value={inputs.itemTag} onChange={(e) => updateInput("itemTag", e.target.value)} placeholder="e.g. XV-101" /></label>
          <label><span className={labelClass}>Process fluid / composition</span><input className={fieldClass} value={inputs.fluid} onChange={(e) => updateInput("fluid", e.target.value)} placeholder="Include relevant composition" /></label>
          <label><span className={labelClass}>Pipe size</span><input className={fieldClass} value={inputs.pipeSize} onChange={(e) => updateInput("pipeSize", e.target.value)} placeholder="e.g. 8 in / DN 200" /></label>
          <label><span className={labelClass}>Piping line class</span><input className={fieldClass} value={inputs.lineClass} onChange={(e) => updateInput("lineClass", e.target.value)} placeholder="As specified by project" /></label>
          <label><span className={labelClass}>Design pressure ({inputs.pressureUnit})</span><input className={fieldClass} type="number" min="0" step="any" value={inputs.designPressure} onChange={(e) => updateInput("designPressure", e.target.value)} /></label>
          <label><span className={labelClass}>Operating pressure ({inputs.pressureUnit})</span><input className={fieldClass} type="number" min="0" step="any" value={inputs.operatingPressure} onChange={(e) => updateInput("operatingPressure", e.target.value)} /></label>
          <label><span className={labelClass}>Pressure unit</span><select className={fieldClass} value={inputs.pressureUnit} onChange={(e) => updateInput("pressureUnit", e.target.value as ValveInputs["pressureUnit"])}><option value="">Select unit</option><option>bar(g)</option><option>kPa(g)</option><option>psi(g)</option></select></label>
          <label><span className={labelClass}>Minimum design temperature ({inputs.temperatureUnit})</span><input className={fieldClass} type="number" step="any" value={inputs.designTemperatureMin} onChange={(e) => updateInput("designTemperatureMin", e.target.value)} /></label>
          <label><span className={labelClass}>Maximum design temperature ({inputs.temperatureUnit})</span><input className={fieldClass} type="number" step="any" value={inputs.designTemperatureMax} onChange={(e) => updateInput("designTemperatureMax", e.target.value)} /></label>
          <label><span className={labelClass}>Operating temperature ({inputs.temperatureUnit})</span><input className={fieldClass} type="number" step="any" value={inputs.operatingTemperature} onChange={(e) => updateInput("operatingTemperature", e.target.value)} /></label>
          <label><span className={labelClass}>Temperature unit</span><select className={fieldClass} value={inputs.temperatureUnit} onChange={(e) => updateInput("temperatureUnit", e.target.value as ValveInputs["temperatureUnit"])}><option value="">Select unit</option><option>°C</option><option>°F</option></select></label>
          <label><span className={labelClass}>Valve duty</span><select className={fieldClass} value={inputs.service} onChange={(e) => updateInput("service", e.target.value)}><option value="">Select duty</option><option>Isolation / On-Off</option><option>Throttling / Control</option><option>Non-return / Check</option><option>Compact / High flow</option><option>Other</option></select></label>
          <label><span className={labelClass}>Pressure class / rating</span><input className={fieldClass} value={inputs.pressureClass} onChange={(e) => updateInput("pressureClass", e.target.value)} placeholder="e.g. ASME Class 300" /></label>
          <label><span className={labelClass}>Line velocity (as documented)</span><input className={fieldClass} value={inputs.lineVelocity} onChange={(e) => updateInput("lineVelocity", e.target.value)} placeholder="Value and unit from project documents" /></label>
          <label><span className={labelClass}>Governing standard / edition</span><input className={fieldClass} value={inputs.designStandard} onChange={(e) => updateInput("designStandard", e.target.value)} placeholder="Project-approved standard and edition" /></label>
          <label><span className={labelClass}>End connection / facing</span><input className={fieldClass} value={inputs.endConnection} onChange={(e) => updateInput("endConnection", e.target.value)} placeholder="Confirm against piping class" /></label>
          <label><span className={labelClass}>Requested body material</span><input className={fieldClass} value={inputs.requestedMaterial} onChange={(e) => updateInput("requestedMaterial", e.target.value)} placeholder="Optional, project-approved" /></label>
          <label><span className={labelClass}>Requested trim</span><input className={fieldClass} value={inputs.requestedTrim} onChange={(e) => updateInput("requestedTrim", e.target.value)} placeholder="Optional, project-approved" /></label>
          <label><span className={labelClass}>Flow rate</span><div className="flex gap-2"><input className={fieldClass} type="number" min="0" step="any" value={inputs.flowRate} onChange={(e) => updateInput("flowRate", e.target.value)} /><select className={`${fieldClass} max-w-28`} value={inputs.flowUnit} onChange={(e) => updateInput("flowUnit", e.target.value as ValveInputs["flowUnit"])}><option value="">Select unit</option><option>m³/h</option><option>L/s</option><option>GPM</option></select></div></label>
          <label><span className={labelClass}>Specific gravity (liquid sizing)</span><input className={fieldClass} type="number" min="0" step="any" value={inputs.specificGravity} onChange={(e) => updateInput("specificGravity", e.target.value)} /></label>
          <label><span className={labelClass}>Allowable pressure drop ({inputs.pressureUnit})</span><input className={fieldClass} type="number" min="0" step="any" value={inputs.pressureDrop} onChange={(e) => updateInput("pressureDrop", e.target.value)} /></label>
          <label><span className={labelClass}>Quantity</span><input className={fieldClass} type="number" min="1" step="1" value={inputs.quantity} onChange={(e) => updateInput("quantity", e.target.value)} /></label>
          <label className="flex items-center gap-2 rounded-lg border border-ink-700 bg-ink-950/40 px-3 py-2.5 font-sans text-sm text-paper-200/90">
            <input type="checkbox" checked={inputs.sour} onChange={(e) => updateInput("sour", e.target.checked)} className="h-4 w-4 accent-[var(--color-teal)]" />
            Sour service / H₂S present
          </label>
          {inputs.sour && <label><span className={labelClass}>H₂S partial pressure</span><div className="flex gap-2"><input className={fieldClass} type="number" min="0" step="any" value={inputs.h2sPartialPressure} onChange={(e) => updateInput("h2sPartialPressure", e.target.value)} /><select className={`${fieldClass} max-w-24`} value={inputs.h2sPressureUnit} onChange={(e) => updateInput("h2sPressureUnit", e.target.value as ValveInputs["h2sPressureUnit"])}><option value="">Select unit</option><option>bar</option><option>kPa</option><option>psi</option></select></div></label>}
          <label className="sm:col-span-2 lg:col-span-3"><span className={labelClass}>Special requirements</span><textarea className={`${fieldClass} min-h-20 resize-y`} value={inputs.requirements} onChange={(e) => updateInput("requirements", e.target.value)} placeholder="Leakage class, fire-safe, emissions, actuator / fail position, materials…" /></label>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button type="button" onClick={() => void validatePackage()} disabled={busy} className="rounded-lg bg-maroon px-4 py-2.5 font-mono text-xs font-semibold text-paper-50 hover:bg-maroon-light disabled:opacity-50">{busy ? "CHECKING…" : "VALIDATE INPUTS"}</button>
          <span className="font-mono text-[10px] text-paper-200/60">Basic completeness/consistency only; approved standards rating data is not configured.</span>
        </div>
        {validationErrors.length > 0 && <IssueList issues={validationErrors} />}
        {generated && (
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Info label="Valve family" value="Not selected — engineering review required" />
            <Info label="Input checks" value={validationErrors.length ? `${validationErrors.length} issue(s)` : "Basic checks passed"} />
            <Info label="Pressure class / size" value="No automatic rating or size recommendation" />
            <Info label="Materials / trim" value="Use project-approved values; engineer to confirm" />
            <Info label="Sizing / Cv" value="Not calculated; vendor-certified sizing required" />
            <Info label="Dimensions / compliance" value="Confirm against certified datasheets and project standards" />
          </div>
        )}
        {inputs.sour && <p className="mt-3 rounded-lg border border-amber-300/25 bg-amber-300/5 p-3 font-sans text-xs text-amber-100/90">Sour service is flagged. This form does not validate NACE suitability; engineering must confirm full environmental conditions and material qualification.</p>}
            </details>
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
              <button type="button" className={buttonClass} onClick={() => setWizardStep(1)}>BACK TO DOCUMENTS</button>
              <button type="button" className="rounded-lg bg-maroon px-4 py-2.5 font-mono text-xs font-semibold text-paper-50 transition hover:bg-maroon-light" onClick={() => setWizardStep(3)}>
                CONTINUE TO SPEC SUMMARY
              </button>
            </div>
          </>
        )}
      </section>

      {wizardStep === 3 && <section className={panelClass}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-wide text-rose/80">Engineering review dashboard</p>
            <h2 className="mt-1 font-mono text-lg font-semibold">Extracted context & specification review</h2>
          </div>
          <span className="rounded-full border border-amber-300/30 bg-amber-300/5 px-3 py-1 font-mono text-[9px] uppercase text-amber-200">
            Unverified inputs · engineer approval required
          </span>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Info label="Process fluid / composition" value={inputs.fluid || "Not supplied"} />
          <Info label="Design pressure" value={formatWithUnit(inputs.designPressure, inputs.pressureUnit)} />
          <Info label="Operating pressure" value={formatWithUnit(inputs.operatingPressure, inputs.pressureUnit)} />
          <Info label="Design temperature range" value={inputs.designTemperatureMin && inputs.designTemperatureMax ? `${inputs.designTemperatureMin} to ${inputs.designTemperatureMax} ${inputs.temperatureUnit || "[unit required]"}` : "Not supplied"} />
          <Info label="Operating temperature" value={formatWithUnit(inputs.operatingTemperature, inputs.temperatureUnit)} />
          <Info label="Pipe size / line class" value={[inputs.pipeSize, inputs.lineClass].filter(Boolean).join(" · ") || "Not supplied"} />
          <Info label="Flow rate / line velocity" value={[inputs.flowRate && `${inputs.flowRate} ${inputs.flowUnit}`, inputs.lineVelocity].filter(Boolean).join(" · ") || "Not supplied"} />
          <Info label="Pressure class / end connection" value={[inputs.pressureClass, inputs.endConnection].filter(Boolean).join(" · ") || "Not supplied"} />
          <Info label="Body material / trim" value={[inputs.requestedMaterial, inputs.requestedTrim].filter(Boolean).join(" · ") || "Not supplied"} />
          <Info label="Governing standard / edition" value={inputs.designStandard || "Not supplied"} />
          <Info label="Valve family" value="No automatic selection — requires engineering review" />
          <Info label="Catalog comparison" value="Use the Dashboard catalog section to compare entered fields; no equivalence claim is made" />
        </div>
        <p className="mt-4 rounded-lg border border-amber-300/20 bg-amber-300/5 p-3 font-sans text-xs leading-relaxed text-amber-100/85">
          AI extraction transcribes evidence; it does not calculate NPS, pressure-temperature ratings, material suitability, trim, Cv, or standards compliance. Alternative options are not asserted as equivalent without validated comparable specifications. Confirm all design selections with the project engineering authority.
        </p>
        <label className="mt-4 flex items-start gap-2 font-sans text-xs text-paper-200/85">
          <input
            type="checkbox"
            checked={engineeringReviewConfirmed}
            onChange={(event) => setEngineeringReviewConfirmed(event.target.checked)}
            className="mt-0.5 h-4 w-4 accent-[var(--color-teal)]"
          />
          <span>I reviewed these source values and catalog comparisons and want to add them to the RFQ as an unapproved draft.</span>
        </label>
        <button
          type="button"
          className="mt-3 rounded-lg bg-maroon px-5 py-3 font-mono text-sm font-semibold text-paper-50 transition hover:bg-maroon-light disabled:cursor-not-allowed disabled:opacity-50"
          disabled={!engineeringReviewConfirmed || !hasSpecInputs}
          onClick={useReviewedSpecInComposer}
        >
          GENERATE RFQ & AUTO-BCC SUPPLIERS
        </button>
        <button type="button" className={`${buttonClass} ml-3`} onClick={() => setWizardStep(2)}>BACK TO ANALYSIS</button>
      </section>}

    </div>
  );
}

function IssueList({ issues }: { issues: string[] }) {
  return (
    <div className="mt-4 rounded-lg border border-amber-300/30 bg-amber-300/5 p-3">
      <p className="font-mono text-[10px] uppercase tracking-wide text-amber-200">Resolve these input issues</p>
      <ul className="mt-2 list-disc space-y-1 pl-5 font-sans text-xs text-amber-100/90">{issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>
    </div>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-3"><p className="font-mono text-[10px] uppercase tracking-wide text-paper-200/60">{label}</p><p className="mt-1 font-sans text-sm text-paper-50">{value}</p></div>;
}

function LearningTip({ term, explanation }: { term: string; explanation: string }) {
  return (
    <details className="group relative">
      <summary className="cursor-pointer list-none rounded-full border border-ink-700 px-3 py-1.5 font-mono text-[9px] text-teal transition hover:border-teal/50">
        What does {term} mean?
      </summary>
      <span className="absolute left-0 top-full z-50 mt-2 hidden w-72 max-w-[80vw] rounded-lg border border-teal/30 bg-ink-950 p-3 font-sans text-xs leading-relaxed text-paper-200 shadow-xl group-open:block">
        {explanation}
      </span>
    </details>
  );
}
