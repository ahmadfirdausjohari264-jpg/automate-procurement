"""Persistent, owner-scoped V-SMART procurement cases and decision helpers."""
import json
import math
import os
import re
import threading
import uuid
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional


VSMART_ROOT = Path("./data/vsmart")
_CASE_ID = re.compile(r"^[0-9a-f]{32}$")
_CASE_FIELDS = {
    "title", "inputs", "rfq_text", "rfq_reviewed", "discovery_query",
    "suppliers", "quotes", "bids", "weights", "evaluation", "decision",
}
QUOTE_EXTENSIONS = {
    ".pdf", ".doc", ".docx", ".rtf", ".txt", ".csv", ".xls", ".xlsx", ".xlsm",
    ".ppt", ".pptx", ".odt", ".ods",
}
_LOCK = threading.RLock()


def _now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _case_path(case_id: str) -> Path:
    if not _CASE_ID.fullmatch(case_id or ""):
        raise ValueError("Invalid V-SMART case ID.")
    return VSMART_ROOT / case_id / "case.json"


def _write(record: Dict) -> None:
    path = _case_path(record["id"])
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    temp.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(temp, path)


def _event(action: str, actor: str, detail: str, **extra) -> Dict:
    return {
        "id": uuid.uuid4().hex,
        "timestamp": _now(),
        "actor": actor,
        "action": action,
        "detail": detail,
        **extra,
    }


class VSmartStore:
    """JSON-backed case store; authenticated API callers enforce owner scope."""

    def create(self, owner: str, actor: str, inputs: Optional[Dict] = None) -> Dict:
        if not owner:
            raise ValueError("A case owner is required.")
        now = _now()
        record = {
            "id": uuid.uuid4().hex,
            "owner": owner,
            "title": "Untitled valve procurement",
            "created_at": now,
            "updated_at": now,
            "inputs": inputs or {},
            "rfq_text": "",
            "rfq_reviewed": {"reviewed": False},
            "discovery_query": "",
            "suppliers": [],
            "quotes": [],
            "bids": [],
            "weights": {
                "technical": 40,
                "price": 30,
                "lead_time": 20,
                "capability": 10,
            },
            "evaluation": None,
            "decision": None,
            "audit": [_event("case_created", actor, "V-SMART case created.")],
        }
        with _LOCK:
            _write(record)
        return record

    def list(self, owner: Optional[str]) -> List[Dict]:
        records = []
        with _LOCK:
            for path in VSMART_ROOT.glob("*/case.json"):
                record = json.loads(path.read_text(encoding="utf-8"))
                if owner is None or record.get("owner") == owner:
                    records.append(record)
        return sorted(records, key=lambda row: row.get("updated_at", ""), reverse=True)

    def get(self, case_id: str, owner: Optional[str]) -> Optional[Dict]:
        path = _case_path(case_id)
        with _LOCK:
            if not path.is_file():
                return None
            record = json.loads(path.read_text(encoding="utf-8"))
        if owner is not None and record.get("owner") != owner:
            return None
        return record

    def update(self, case_id: str, owner: Optional[str], actor: str,
               changes: Dict, action: str = "case_updated",
               detail: str = "V-SMART case updated.") -> Optional[Dict]:
        unknown = set(changes) - _CASE_FIELDS
        if unknown:
            raise ValueError(f"Unsupported V-SMART case fields: {', '.join(sorted(unknown))}.")
        with _LOCK:
            path = _case_path(case_id)
            if not path.is_file():
                return None
            record = json.loads(path.read_text(encoding="utf-8"))
            if owner is not None and record.get("owner") != owner:
                return None
            record.update(changes)
            record["updated_at"] = _now()
            record.setdefault("audit", []).append(_event(action, actor, detail))
            _write(record)
            return record

    def append_event(self, case_id: str, owner: Optional[str], actor: str,
                     action: str, detail: str, **extra) -> Optional[Dict]:
        with _LOCK:
            path = _case_path(case_id)
            if not path.is_file():
                return None
            record = json.loads(path.read_text(encoding="utf-8"))
            if owner is not None and record.get("owner") != owner:
                return None
            record.setdefault("audit", []).append(_event(action, actor, detail, **extra))
            record["updated_at"] = _now()
            _write(record)
            return record

    def quote_directory(self, case_id: str) -> Path:
        _case_path(case_id)
        return VSMART_ROOT / case_id / "quotes"

    def quote_path(self, case_id: str, filename: str) -> Path:
        path = self.quote_directory(case_id) / Path(filename).name
        if path.parent != self.quote_directory(case_id):
            raise ValueError("Invalid quote file path.")
        return path


def validate_case_inputs(inputs: Dict) -> List[str]:
    """Check completeness and basic numeric consistency, not code compliance."""
    errors = []
    for key, label in (
        ("itemTag", "Item tag"),
        ("fluid", "Process fluid"),
        ("pipeSize", "Pipe size"),
        ("service", "Valve duty"),
        ("designStandard", "Governing design standard and edition"),
        ("endConnection", "End connection"),
    ):
        if not str(inputs.get(key) or "").strip():
            errors.append(f"{label} is required.")

    def positive(key: str, label: str, required: bool = True):
        raw = str(inputs.get(key) or "").strip()
        if not raw:
            if required:
                errors.append(f"{label} is required.")
            return None
        try:
            value = float(raw)
        except ValueError:
            errors.append(f"{label} must be numeric.")
            return None
        if not math.isfinite(value) or value <= 0:
            errors.append(f"{label} must be greater than zero.")
            return None
        return value

    design_pressure = positive("designPressure", "Design pressure")
    operating_pressure = positive("operatingPressure", "Operating pressure")
    if design_pressure is not None and operating_pressure is not None:
        if design_pressure < operating_pressure:
            errors.append("Design pressure must not be lower than operating pressure.")

    def finite_temperature(key: str, label: str):
        raw = str(inputs.get(key) or "").strip()
        if not raw:
            errors.append(f"{label} is required.")
            return None
        try:
            value = float(raw)
        except ValueError:
            errors.append(f"{label} must be numeric.")
            return None
        if not math.isfinite(value):
            errors.append(f"{label} must be a finite number.")
            return None
        return value

    design_min = finite_temperature("designTemperatureMin", "Minimum design temperature")
    design_max = finite_temperature("designTemperatureMax", "Maximum design temperature")
    operating_temp = finite_temperature("operatingTemperature", "Operating temperature")
    if design_min is not None and design_max is not None:
        if design_min > design_max:
            errors.append("Minimum design temperature must not exceed maximum design temperature.")
        if operating_temp is not None and not design_min <= operating_temp <= design_max:
            errors.append("Operating temperature must fall within the design temperature range.")

    try:
        quantity = int(str(inputs.get("quantity") or ""))
        if quantity < 1:
            raise ValueError
    except ValueError:
        errors.append("Quantity must be a whole number greater than zero.")

    if inputs.get("sour") and positive("h2sPartialPressure", "H₂S partial pressure") is None:
        pass

    sizing_values = ("flowRate", "specificGravity", "pressureDrop")
    if any(str(inputs.get(key) or "").strip() for key in sizing_values):
        for key, label in (
            ("flowRate", "Flow rate"),
            ("specificGravity", "Specific gravity"),
            ("pressureDrop", "Allowable pressure drop"),
        ):
            positive(key, label)
    return errors


def evaluate_bids(bids: List[Dict], weights: Dict) -> Dict:
    """Compute transparent relative scores; only confirmed eligible bids rank."""
    keys = ("technical", "price", "lead_time", "capability")
    try:
        normalized_weights = {key: float(weights[key]) for key in keys}
    except (KeyError, TypeError, ValueError):
        raise ValueError("Provide weights for technical, price, lead_time and capability.")
    if any(not math.isfinite(value) or value < 0 for value in normalized_weights.values()):
        raise ValueError("Evaluation weights must be finite, non-negative percentages.")
    if not math.isclose(sum(normalized_weights.values()), 100.0, abs_tol=0.001):
        raise ValueError("Evaluation weights must total exactly 100%.")

    states = []
    for index, bid in enumerate(bids):
        gates = bid.get("mandatory_gates") or {}
        gate_values = list(gates.values())
        if any(value == "fail" for value in gate_values):
            eligibility = "non_compliant"
        elif not gate_values or any(value != "pass" for value in gate_values):
            eligibility = "review_required"
        else:
            eligibility = "eligible"
        try:
            price = float(bid.get("price"))
            lead = float(bid.get("lead_weeks"))
            technical = float(bid.get("technical_score"))
            capability = float(bid.get("capability_score"))
        except (TypeError, ValueError):
            price = lead = technical = capability = math.nan
        if not all(math.isfinite(value) for value in (price, lead, technical, capability)):
            eligibility = "review_required" if eligibility != "non_compliant" else eligibility
        elif price <= 0 or lead <= 0 or not 0 <= technical <= 100 or not 0 <= capability <= 100:
            eligibility = "review_required" if eligibility != "non_compliant" else eligibility
        if not str(bid.get("currency") or "").strip():
            eligibility = "review_required" if eligibility != "non_compliant" else eligibility
        states.append({
            "index": index,
            "vendor": str(bid.get("vendor") or f"Bid {index + 1}"),
            "currency": str(bid.get("currency") or "").upper(),
            "eligibility": eligibility,
            "raw": (price, lead, technical, capability),
        })

    eligible = [row for row in states if row["eligibility"] == "eligible"]
    currencies = {row["currency"] for row in eligible}
    if len(currencies) > 1:
        for row in eligible:
            row["eligibility"] = "review_required"
        eligible = []
        currency_warning = "Eligible bids use different currencies. Convert them using an approved exchange rate before ranking."
    else:
        currency_warning = None

    scored = []
    if eligible:
        lowest = min(row["raw"][0] for row in eligible)
        shortest = min(row["raw"][1] for row in eligible)
        for row in eligible:
            price, lead, technical, capability = row["raw"]
            components = {
                "technical": technical,
                "price": lowest / price * 100,
                "lead_time": shortest / lead * 100,
                "capability": capability,
            }
            total = sum(
                components[key] * normalized_weights[key] / 100
                for key in keys
            )
            scored.append({
                "index": row["index"],
                "vendor": row["vendor"],
                "eligibility": row["eligibility"],
                "currency": row["currency"],
                "components": components,
                "weighted_score": round(total, 2),
            })
    scored.sort(key=lambda row: row["weighted_score"], reverse=True)
    results = {row["index"]: row for row in scored}
    for row in states:
        if row["index"] not in results:
            results[row["index"]] = {
                "index": row["index"],
                "vendor": row["vendor"],
                "eligibility": row["eligibility"],
                "currency": row["currency"],
                "components": None,
                "weighted_score": None,
            }
    return {
        "weights": normalized_weights,
        "ranking": [results[row["index"]] for row in scored],
        "bids": [results[index] for index in range(len(bids))],
        "recommendation": scored[0]["vendor"] if scored else None,
        "status": "recommendation_pending_human_review" if scored else "no_eligible_bid",
        "warning": currency_warning,
        "criteria_version": "v1",
        "calculated_at": _now(),
    }


vsmart_store = VSmartStore()
