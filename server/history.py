"""On-disk history of completed extraction jobs.

Keeps a lightweight index (``data/history.json``) for fast listing plus a full
record (``data/workspaces/<job_id>/job.json``) per run so past ITBs can be
reopened — and their specification sheet downloaded — after a backend restart.
"""
import json
import logging
import os
import shutil
import tempfile
import threading
import uuid
from pathlib import Path
from typing import Dict, List, Optional

DATA_ROOT = Path("./data")
WORKSPACE_ROOT = DATA_ROOT / "workspaces"
INDEX_PATH = DATA_ROOT / "history.json"


class HistoryStorageError(RuntimeError):
    """A history record could not be read or saved."""


def _read_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise HistoryStorageError(f"Could not read history data: {path}") from exc


def _write_json(path: Path, value) -> None:
    temp_path = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=path.parent, delete=False,
        ) as temp:
            temp_path = Path(temp.name)
            json.dump(value, temp, indent=2)
            temp.flush()
            os.fsync(temp.fileno())
        os.replace(temp_path, path)
    except (OSError, TypeError, ValueError) as exc:
        raise HistoryStorageError(f"Could not save history data: {path}") from exc
    finally:
        if temp_path is not None and temp_path.exists():
            temp_path.unlink()


def _title_and_subtitle(job) -> tuple:
    """Derive a human-readable title and subtitle for a job's history entry."""
    data = job.data or {}
    meta = data.get("meta") or {}
    title = (meta.get("project_title") or "").strip()
    if not title:
        title = (meta.get("project_ref") or "").strip()
    if not title and job.files:
        title = job.files[0]
    if not title:
        title = "Untitled ITB"

    bits: List[str] = []
    ref = (meta.get("project_ref") or "").strip()
    if ref and ref != title:
        bits.append(ref)
    buyer = (meta.get("buyer") or "").strip()
    if buyer:
        bits.append(buyer)
    if not bits:
        n = len(job.files)
        bits.append(f"{n} file" + ("" if n == 1 else "s"))
    return title, " · ".join(bits)


class HistoryStore:
    """Persists finished jobs to disk and serves the sidebar history list."""

    def __init__(self, workspace_root: Path = None, index_path: Path = None):
        """Resolve storage paths and load the existing index into memory."""
        self.workspace_root = Path(workspace_root) if workspace_root else WORKSPACE_ROOT
        self.index_path = Path(index_path) if index_path else INDEX_PATH
        self._lock = threading.Lock()
        self._index_error: Optional[HistoryStorageError] = None
        try:
            self._index: List[Dict] = self._read_index()
        except HistoryStorageError as exc:
            logging.getLogger(__name__).exception("Could not load history index")
            self._index = []
            self._index_error = exc

    def _require_index(self):
        if self._index_error is not None:
            raise self._index_error

    def _read_index(self) -> List[Dict]:
        """Read the index file, reporting corrupt or unreadable data."""
        if not self.index_path.exists():
            return []
        raw = _read_json(self.index_path)
        if not isinstance(raw, list):
            raise HistoryStorageError(f"Invalid history index: {self.index_path}")
        return raw

    def _write_index(self, index):
        """Persist the in-memory index to disk."""
        _write_json(self.index_path, index)

    def save(self, job):
        """Persist a job's full record and upsert its index entry."""
        record = {
            "id": job.id,
            "status": job.status,
            "stage": job.stage,
            "current": job.current,
            "total": job.total,
            "message": job.message,
            "logs": job.logs[-100:],
            "error": job.error,
            "files": job.files,
            "owner": getattr(job, "owner", None),
            "created_at": job.created_at,
            "output_path": job.output_path,
            "config": job.config,
            "data": job.data,
            "email_draft": getattr(job, "email_draft", None),
            "versions": job.versions,
            "audit": job.audit[-100:],
        }
        entry = record.copy()
        entry.pop("logs", None)
        entry.pop("data", None)
        entry.pop("email_draft", None)

        title, subtitle = _title_and_subtitle(job)
        data = job.data or {}
        entry.update({
            "title": title,
            "subtitle": subtitle,
            "owner": getattr(job, "owner", None),
            "line_items_count": data.get("line_items_count", len(data.get("line_items", []) or [])),
            "files_count": len(job.files),
            "version_count": len(job.versions),
            "project_ref": (data.get("meta") or {}).get("project_ref"),
            "buyer": (data.get("meta") or {}).get("buyer"),
        })

        with self._lock:
            self._require_index()
            workspace = self.workspace_root / job.id
            record_path = workspace / "job.json"
            previous = _read_json(record_path) if record_path.exists() else None
            _write_json(record_path, record)
            index = [e for e in self._index if e.get("id") != job.id]
            index.insert(0, entry)
            try:
                self._write_index(index)
            except HistoryStorageError:
                try:
                    if previous is None:
                        record_path.unlink()
                    else:
                        _write_json(record_path, previous)
                except (OSError, HistoryStorageError):
                    logging.getLogger(__name__).exception("Could not roll back history record %s", record_path)
                raise
            self._index = index
        return entry

    def list(self, owner: Optional[str] = None) -> List[Dict]:
        """Return history entries, newest first, optionally for one owner only."""
        with self._lock:
            self._require_index()
            items = list(self._index)
        if owner is None:
            return items
        return [e for e in items if e.get("owner") == owner]

    def load(self, job_id: str) -> Optional[Dict]:
        """Return a job's full persisted record, or None if unknown."""
        path = self.workspace_root / job_id / "job.json"
        if not path.exists():
            return None
        record = _read_json(path)
        if not isinstance(record, dict):
            raise HistoryStorageError(f"Invalid history record: {path}")
        return record

    def rename(self, job_id: str, title: str) -> Optional[Dict]:
        """Set a custom title for a history entry and persist the change."""
        title = (title or "").strip()
        if not title:
            return None
        with self._lock:
            self._require_index()
            entry = next((e for e in self._index if e.get("id") == job_id), None)
            if entry is None:
                return None
            entry = {**entry, "title": title}
            index = [entry if e.get("id") == job_id else e for e in self._index]
            record_path = self.workspace_root / job_id / "job.json"
            rec = _read_json(record_path)
            rec["title"] = title
            _write_json(record_path, rec)
            self._write_index(index)
            self._index = index
        return entry

    def delete(self, job_id: str) -> bool:
        """Remove a job from the index, disk record and workspace. Returns success."""
        with self._lock:
            self._require_index()
            before = len(self._index)
            index = [e for e in self._index if e.get("id") != job_id]
            removed = len(index) != before
            if not removed:
                return False
            workspace = self.workspace_root / job_id
            staged = workspace.with_name(f".{workspace.name}.delete-{uuid.uuid4().hex}")
            try:
                exists = workspace.exists()
                if exists:
                    workspace.rename(staged)
            except OSError as exc:
                raise HistoryStorageError(f"Could not stage history deletion: {workspace}") from exc
            try:
                self._write_index(index)
            except HistoryStorageError:
                if exists:
                    try:
                        staged.rename(workspace)
                    except OSError as exc:
                        raise HistoryStorageError(f"Could not restore staged history data: {staged}") from exc
                raise
            self._index = index
            if exists:
                try:
                    shutil.rmtree(staged)
                except OSError as exc:
                    raise HistoryStorageError(f"History entry removed, but cleanup failed: {staged}") from exc
        return removed


history_store = HistoryStore()
