"""Persisted master list of suppliers the buyer curates by hand.

Unlike ``server/suppliers.py`` (which searches the live web for a specific ITB),
this store is a durable directory of vendors the user wants to keep and reuse.
Entries can be added manually from the UI or imported from a run's supplier
shortlist, and they survive restarts via ``data/suppliers.json``.
"""
import json
import re
import threading
import uuid
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional

DATA_ROOT = Path("./data")
STORE_PATH = DATA_ROOT / "suppliers.json"

# Order of the user-editable text fields; used to normalise incoming payloads.
_FIELDS = ("company_name", "business_scope", "website", "email", "contact", "source", "notes", "tags")
_SCOPE_TAG_RULES = {
    "water works valves": ["water-works-valves", "valves"],
    "resilient seated gate valves": ["gate-valves", "resilient-seated"],
    "air release valves": ["air-release-valves"],
    "check valves": ["check-valves"],
    "municipal fittings": ["municipal-fittings", "fittings"],
    "industrial valves": ["industrial-valves", "valves"],
    "pipeline strainers": ["strainers", "pipeline"],
    "butt weld fittings": ["butt-weld", "fittings"],
}
_SCOPE_DELIMITERS = re.compile(r"[,;/&\u2022\u00b7\u25aa\u25cf\u25e6]+|\band\b", re.IGNORECASE)
_SCOPE_PREFIXES = re.compile(
    r"\b(?:supply|supplies|supplier|suppliers|service|services)\s+(?:of|for)\b",
    re.IGNORECASE,
)
_SCOPE_STOP_WORDS = {
    "a", "an", "as", "by", "etc", "for", "from", "in", "including", "of",
    "on", "or", "the", "to", "with", "supply", "supplies", "supplier",
    "suppliers", "specialized", "specialised",
    "manufacturer", "manufacturers", "manufacturing", "distributor",
    "distributors", "stockist", "stockists", "company", "companies",
    "provides", "providing",
}


def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def _clean(value) -> str:
    return (value or "").strip() if isinstance(value, str) else ""


def _clean_tags(value) -> List[str]:
    """Normalize legacy delimited strings and arrays into lowercase tag lists."""
    raw_tags = value if isinstance(value, list) else re.split(r"[,;\n]+", value) if isinstance(value, str) else []
    tags = []
    seen = set()
    for raw in raw_tags:
        if not isinstance(raw, str):
            continue
        tag = re.sub(r"^[^\w]+|[^\w]+$", "", raw.strip().lower(), flags=re.UNICODE)
        tag = " ".join(tag.split())
        if tag and tag not in seen:
            tags.append(tag)
            seen.add(tag)
    return tags


def extract_business_scope_tags(value) -> List[str]:
    """Convert scope descriptions into stable, searchable engineering tags."""
    if not isinstance(value, str) or not value.strip():
        return []

    tags: List[str] = []
    seen = set()
    for segment in _SCOPE_DELIMITERS.split(value.lower()):
        segment = _SCOPE_PREFIXES.sub(" ", segment)
        words = re.sub(r"[^a-z0-9\s-]", " ", segment).replace("-", " ").split()
        words = [
            word for word in words
            if len(word) > 1 and word not in _SCOPE_STOP_WORDS
        ]
        if not words:
            continue

        phrase = " ".join(words)
        additions = _SCOPE_TAG_RULES.get(phrase, ["-".join(words)])
        for tag in additions:
            normalized = _clean_tags([tag])
            if normalized and normalized[0] not in seen:
                tags.append(normalized[0])
                seen.add(normalized[0])
    return tags


class SupplierStore:
    """Thread-safe, file-backed directory of curated suppliers."""

    def __init__(self, path: Path = None):
        self.path = Path(path) if path else STORE_PATH
        self._lock = threading.Lock()
        self._items: List[Dict] = self._read()

    def _read(self) -> List[Dict]:
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            if not isinstance(raw, list):
                return []
            return [self._normalise(item, base=item) for item in raw if isinstance(item, dict)]
        except Exception:
            return []

    def _write(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps(self._items, indent=2), encoding="utf-8")

    @staticmethod
    def _normalise(
        payload: Dict,
        base: Optional[Dict] = None,
        derive_scope_tags: bool = False,
    ) -> Dict:
        """Merge an incoming payload over an existing entry, trimming strings."""
        item = dict(base or {})
        for field in _FIELDS:
            if field in payload:
                item[field] = (
                    _clean_tags(payload.get(field))
                    if field == "tags"
                    else _clean(payload.get(field))
                )
        item.setdefault("company_name", "")
        item.setdefault("business_scope", "")
        item.setdefault("website", "")
        item.setdefault("email", "")
        item.setdefault("contact", "")
        item.setdefault("source", "")
        item.setdefault("notes", "")
        item["tags"] = _clean_tags(item.get("tags"))
        if derive_scope_tags:
            previous_scope_tags = set(_clean_tags((base or {}).get("_scope_derived_tags")))
            manual_tags = [tag for tag in item["tags"] if tag not in previous_scope_tags]
            scope_tags = extract_business_scope_tags(item.get("business_scope"))
            item["tags"] = _clean_tags([*manual_tags, *scope_tags])
            item["_scope_derived_tags"] = scope_tags
            item["_scope_tags_migrated"] = True
        return item

    @staticmethod
    def _public(item: Dict) -> Dict:
        return {key: value for key, value in item.items() if not key.startswith("_")}

    def migrate_business_scope_tags(self) -> int:
        """One-time, idempotent migration of scope descriptions to tag arrays."""
        migrated = 0
        with self._lock:
            for item in self._items:
                if item.get("_scope_tags_migrated"):
                    continue
                existing = _clean_tags(item.get("tags"))
                extracted = extract_business_scope_tags(item.get("business_scope"))
                merged = _clean_tags([*existing, *extracted])
                if merged != existing:
                    item["tags"] = merged
                    item["updated_at"] = _now()
                item["_scope_derived_tags"] = extracted
                item["_scope_tags_migrated"] = True
                migrated += 1
            if migrated:
                self._write()
        return migrated

    def list(self) -> List[Dict]:
        """Return every curated supplier in the shared master directory."""
        with self._lock:
            items = list(self._items)
        return [self._public(item) for item in items]

    def get(self, supplier_id: str) -> Optional[Dict]:
        with self._lock:
            item = next((s for s in self._items if s.get("id") == supplier_id), None)
        return self._public(item) if item else None

    @staticmethod
    def _can_write(entry: Optional[Dict], owner: Optional[str]) -> bool:
        """A supplier is writable by its owner, or by anyone when unowned/shared."""
        if entry is None:
            return False
        return not entry.get("owner") or entry.get("owner") == owner

    def add(self, payload: Dict, owner: Optional[str] = None) -> Optional[Dict]:
        """Add one supplier. Returns the entry, or None if it has no name/website."""
        item = self._normalise(payload, derive_scope_tags=True)
        if not item["company_name"] and not item["website"]:
            return None
        item["id"] = uuid.uuid4().hex[:12]
        item["owner"] = owner or ""
        item["created_at"] = _now()
        item["updated_at"] = item["created_at"]
        with self._lock:
            self._items.insert(0, item)
            self._write()
        return self._public(item)

    def add_many(self, payloads: List[Dict], owner: Optional[str] = None) -> Dict:
        """Bulk-add suppliers (e.g. a whole run shortlist); skips blanks/dupes.

        A supplier is considered a duplicate when its (case-insensitive) website
        domain OR company name already exists in the directory.
        """
        added, skipped = 0, 0
        with self._lock:
            existing = {
                self._key(s) for s in self._items
            }
            for payload in payloads or []:
                item = self._normalise(payload, derive_scope_tags=True)
                if not item["company_name"] and not item["website"]:
                    skipped += 1
                    continue
                key = self._key(item)
                if key and key in existing:
                    skipped += 1
                    continue
                item["id"] = uuid.uuid4().hex[:12]
                item["owner"] = owner or ""
                item["created_at"] = _now()
                item["updated_at"] = item["created_at"]
                self._items.insert(0, item)
                if key:
                    existing.add(key)
                added += 1
            if added:
                self._write()
        return {"added": added, "skipped": skipped, "total": len(self._items)}

    @staticmethod
    def _key(item: Dict) -> str:
        """Dedupe key: website domain first, else the normalised company name."""
        website = _clean(item.get("website")).lower()
        if website:
            return website.replace("https://", "").replace("http://", "").rstrip("/").split("/")[0]
        name = " ".join(_clean(item.get("company_name")).lower().split())
        return name

    def update(self, supplier_id: str, payload: Dict, owner: Optional[str] = None) -> Optional[Dict]:
        """Patch one supplier's fields. Returns the updated entry or None.

        Shared (unowned) entries and the caller's own entries are editable;
        another user's entry is left untouched (returns None).
        """
        with self._lock:
            idx = next((i for i, s in enumerate(self._items) if s.get("id") == supplier_id), None)
            if idx is None or not self._can_write(self._items[idx], owner):
                return None
            base = self._items[idx]
            scope_changed = (
                "business_scope" in payload
                and _clean(payload.get("business_scope")) != _clean(base.get("business_scope"))
            )
            updated = self._normalise(payload, base=base, derive_scope_tags=scope_changed)
            updated["updated_at"] = _now()
            self._items[idx] = updated
            self._write()
            return self._public(updated)

    def delete(self, supplier_id: str, owner: Optional[str] = None) -> bool:
        """Remove a supplier the caller may write. Returns whether it was removed."""
        with self._lock:
            entry = next((s for s in self._items if s.get("id") == supplier_id), None)
            if not self._can_write(entry, owner):
                return False
            before = len(self._items)
            self._items = [s for s in self._items if s.get("id") != supplier_id]
            removed = len(self._items) != before
            if removed:
                self._write()
            return removed


supplier_store = SupplierStore()
