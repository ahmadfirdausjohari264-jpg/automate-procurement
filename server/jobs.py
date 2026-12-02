"""In-memory job queue that runs the extraction pipeline in a thread pool."""
import os
import logging
import shutil
import threading
import traceback
import uuid
import zipfile
import io
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field, replace
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional

from .history import HistoryStorageError, history_store
from .email_drafts import build_email_draft, sync_attachment_references
from .email_sanitizer import sanitize_email_text
from .pipeline import rebuild_artifacts, run_pipeline
from .upload_guard import ALLOWED_EXTENSIONS, UploadValidationError, save_uploads

# Where uploaded files and per-job output workspaces are stored.
UPLOAD_ROOT = Path("./data/uploads")
WORKSPACE_ROOT = Path("./data/workspaces")

_EDITABLE_ITEM_FIELDS = (
    "item_no", "item_name", "item_number", "description", "qty", "uom",
)


class JobEditError(RuntimeError):
    """Raised when a job cannot be edited in its current state."""

    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.status_code = status_code


def _clean_item_text(value):
    """Trim an editable item field, treating blank input as cleared."""
    if value is None:
        return None
    text = str(value).strip()
    return text or None


@dataclass
class Job:
    """State for a single extraction job, as seen by the API and the UI."""
    id: str
    status: str = "queued"
    stage: str = "queued"
    current: int = 0
    total: int = 0
    message: str = "Queued"
    logs: List[Dict] = field(default_factory=list)
    error: Optional[str] = None
    output_path: Optional[str] = None
    files: List[str] = field(default_factory=list)
    data: Optional[Dict] = None
    email_draft: Optional[Dict] = None
    config: Optional[Dict] = None
    versions: List[Dict] = field(default_factory=list)
    audit: List[Dict] = field(default_factory=list)
    owner: Optional[str] = None
    created_at: str = field(default_factory=lambda: datetime.now().isoformat())

    def to_dict(self) -> Dict:
        """Serialise the job for the JSON API (keeps only the last 50 logs)."""
        return {
            "id": self.id,
            "status": self.status,
            "stage": self.stage,
            "current": self.current,
            "total": self.total,
            "message": self.message,
            "logs": self.logs[-50:],
            "error": self.error,
            "files": self.files,
            "result": self._result_summary(),
            "email_draft": self.email_draft,
            "versions": self.versions,
            "audit": self.audit[-100:],
            "owner": self.owner,
            "created_at": self.created_at,
        }

    @classmethod
    def from_record(cls, record: Dict) -> "Job":
        """Rebuild a Job from a persisted history record (for reload after restart)."""
        return cls(
            id=record.get("id", ""),
            status=record.get("status", "done"),
            stage=record.get("stage", "done"),
            current=record.get("current", 0),
            total=record.get("total", 0),
            message=record.get("message", ""),
            logs=record.get("logs", []),
            error=record.get("error"),
            output_path=record.get("output_path"),
            files=record.get("files", []),
            data=record.get("data"),
            email_draft=record.get("email_draft"),
            config=record.get("config"),
            versions=record.get("versions", []),
            audit=record.get("audit", []),
            owner=record.get("owner"),
            created_at=record.get("created_at", ""),
        )

    def _result_summary(self):
        """Return the trimmed result payload, or None while the job runs."""
        if self.status != "done" or not self.data:
            return None
        d = self.data
        return {
            "files_processed": d.get("files_processed", 0),
            "source_files": d.get("source_files", []),
            "line_items_count": d.get("line_items_count", 0),
            "line_items": d.get("line_items", [])[:100],
            "rfq_emails": d.get("rfq_emails", []),
            "meta": d.get("meta", {}),
            "technical_count": len(d.get("technical_requirements", [])),
            "submission_count": len(d.get("submission_rules", [])),
            "mandatory_count": len(d.get("mandatory_requirements", [])),
            "suppliers": d.get("suppliers", []),
            "has_output": bool(self.output_path),
        }


class JobManager:
    """Creates jobs, saves uploads and executes the pipeline in the background."""

    def __init__(self, max_workers: int = 2):
        """Set up the in-memory job store and the worker thread pool."""
        self._jobs: Dict[str, Job] = {}
        # Re-entrant: editing holds the lock while it snapshots a new version.
        self._lock = threading.RLock()
        self._pool = ThreadPoolExecutor(max_workers=max_workers)

    def create(self, files: List, model: Optional[str] = None, include_images: bool = True,
               pattern: str = "*", skip_files: Optional[List[str]] = None,
               owner: Optional[str] = None, api_key: Optional[str] = None,
               provider: Optional[str] = None) -> Job:
        """Save the uploaded files, register a job and start it in the pool."""
        job_id = uuid.uuid4().hex[:12]
        job = Job(id=job_id, owner=owner)
        upload_dir = UPLOAD_ROOT / job_id

        try:
            names = save_uploads(files, upload_dir)
        except Exception:
            shutil.rmtree(upload_dir, ignore_errors=True)
            raise
        if not names:
            shutil.rmtree(upload_dir, ignore_errors=True)
            raise UploadValidationError("No files uploaded.")
        job.files.extend(names)
        job.config = self._build_config(model, include_images, pattern, skip_files, {}, provider)

        with self._lock:
            history_store.save(job)
            self._jobs[job_id] = job

        if job.files:
            more = "…" if len(job.files) > 3 else ""
            self._audit(
                job,
                "run_created",
                f"{len(job.files)} file(s) uploaded: {', '.join(job.files[:3])}{more}",
            )

        try:
            workspace = WORKSPACE_ROOT / job_id
            workspace.mkdir(parents=True, exist_ok=True)
            output_path = workspace / "specification_sheet.docx"
            self._pool.submit(
                self._run, job, str(upload_dir), str(output_path), model, include_images,
                pattern, skip_files, api_key, provider,
            )
        except Exception:
            job.status, job.stage = "error", "interrupted"
            job.message = job.error = "Could not start this run. Retry to process the uploaded files."
            history_store.save(job)
            raise
        return job

    def _run(self, job: Job, upload_dir: str, output_path: str, model, include_images, pattern,
             skip_files: Optional[List[str]] = None, api_key: Optional[str] = None,
             provider: Optional[str] = None):
        """Execute the pipeline for one job, updating state and logging errors."""
        self._update(job, status="running", stage="start", message="Starting pipeline")
        try:
            result = run_pipeline(
                input_dir=upload_dir,
                output_path=output_path,
                model=model,
                include_images=include_images,
                pattern=pattern,
                skip_files=skip_files,
                api_key=api_key,
                provider=provider,
                progress=lambda stage, cur, tot, msg: self._update(
                    job, stage=stage, current=cur, total=tot, message=msg, log=msg
                ),
            )
            job.config = self._build_config(model, include_images, pattern, skip_files, result["processed"], provider)
            has_warnings = bool(result["data"].get("warnings"))
            self._update(
                job,
                message=(
                    "Specification sheet generated with warnings"
                    if has_warnings
                    else "Specification sheet generated"
                ),
                output_path=result["output_path"],
                data=result["data"],
                log="Pipeline complete with warnings" if has_warnings else "Pipeline complete",
            )
            v = self._snapshot_version(job, "run")
            self._audit(
                job,
                "run_completed",
                f"Specification sheet saved as {v['tag']}",
                version=v["id"] if v else None,
            )
            history_store.save(replace(job, status="done", stage="done"))
            self._update(job, status="done", stage="done")
        except Exception as e:
            job.config = self._build_config(model, include_images, pattern, skip_files, {}, provider)
            self._update(
                job,
                status="error",
                stage="error",
                message=str(e),
                error=f"{type(e).__name__}: {e}",
                log=f"ERROR: {e}",
            )
            self._audit(job, "run_failed", str(e))
            try:
                history_store.save(job)
            except HistoryStorageError:
                logging.getLogger(__name__).exception("Could not save failed job %s", job.id)
                self._update(
                    job,
                    message="Could not save job history. Check server logs and available storage.",
                    error="The run could not be saved to history. Check server logs and available storage.",
                )
            traceback.print_exc()

    @staticmethod
    def _build_config(model, include_images, pattern, skip_files, processed: Dict,
                      provider: Optional[str] = None) -> Dict:
        """Capture the settings that produced a run, incl. processed file hashes."""
        return {
            "model": model,
            "provider": provider,
            "include_images": include_images,
            "pattern": pattern,
            "skip_files": list(skip_files or []),
            "processed": processed,
        }

    def add_and_reprocess(self, job_id: str, files: List,
                          api_key: Optional[str] = None,
                          provider: Optional[str] = None) -> Optional[Job]:
        """Append files to a finished job's folder and reprocess only the new ones."""
        with self._lock:
            return self._add_and_reprocess(job_id, files, api_key, provider)

    def _add_and_reprocess(self, job_id: str, files: List,
                           api_key: Optional[str], provider: Optional[str]) -> Optional[Job]:
        job = self.get(job_id)
        if job is None:
            return None
        # Refuse to stack a second incremental run while one is already going.
        if job.status in ("queued", "running"):
            raise UploadValidationError(
                "This run is still processing; wait for it to finish before adding files."
            )

        record = history_store.load(job_id) or {}
        cfg = job.config or (record.get("config") or {})
        upload_dir = UPLOAD_ROOT / job_id
        names = save_uploads(
            files, upload_dir, existing_names=job.files, allow_replace=True
        )
        added = len(names)
        if not added:
            return job
        existing = {name.casefold() for name in job.files}
        for name in names:
            if name.casefold() not in existing:
                job.files.append(name)
                existing.add(name.casefold())

        self._audit(job, "files_added", f"{added} file(s) added, reprocessing queued")
        self._update(
            job,
            status="queued",
            stage="queued",
            current=0,
            total=0,
            message="Adding files…",
            log=f"{added} file(s) added — reprocessing",
        )
        try:
            history_store.save(job)
        except HistoryStorageError:
            job.status, job.stage = "error", "interrupted"
            job.message = job.error = "Could not save this run. Retry after resolving the storage error."
            raise
        try:
            self._pool.submit(self._run_incremental, job, cfg, record, api_key, provider)
        except Exception:
            job.status, job.stage = "error", "interrupted"
            job.message = job.error = "Could not start reprocessing. Retry this run."
            history_store.save(job)
            raise
        return job

    def _run_incremental(self, job: Job, cfg: Dict, record: Dict,
                         api_key: Optional[str] = None,
                         provider: Optional[str] = None):
        """Reprocess only new/changed files for a finished job and save results."""
        upload_dir = str(UPLOAD_ROOT / job.id)
        output_path = job.output_path or str(WORKSPACE_ROOT / job.id / "specification_sheet.docx")
        self._update(job, status="running", stage="start", message="Reprocessing new files")
        try:
            result = run_pipeline(
                input_dir=upload_dir,
                output_path=output_path,
                model=cfg.get("model"),
                include_images=cfg.get("include_images", True),
                pattern=cfg.get("pattern", "*"),
                skip_files=cfg.get("skip_files"),
                previous=record,
                api_key=api_key,
                provider=provider,
                progress=lambda stage, cur, tot, msg: self._update(
                    job, stage=stage, current=cur, total=tot, message=msg, log=msg
                ),
            )
            job.config = {**cfg, "processed": result["processed"]}
            self._update(
                job,
                message="Specification sheet updated",
                output_path=result["output_path"],
                data=result["data"],
                log="Incremental reprocess complete",
            )
            v = self._snapshot_version(job, "reprocess")
            self._audit(
                job,
                "reprocess_completed",
                f"Updated specification sheet saved as {v['tag']}",
                version=v["id"] if v else None,
            )
            history_store.save(replace(job, status="done", stage="done"))
            self._update(job, status="done", stage="done")
        except Exception as e:
            self._update(
                job,
                status="error",
                stage="error",
                message=str(e),
                error=f"{type(e).__name__}: {e}",
                log=f"ERROR: {e}",
            )
            self._audit(job, "reprocess_failed", str(e))
            try:
                history_store.save(job)
            except HistoryStorageError:
                logging.getLogger(__name__).exception("Could not save failed job %s", job.id)
                self._update(
                    job,
                    message="Could not save job history. Check server logs and available storage.",
                    error="The run could not be saved to history. Check server logs and available storage.",
                )
            traceback.print_exc()

    def update_line_item(self, job_id: str, index: int, changes: Dict,
                         actor: Optional[str] = None) -> Job:
        """Apply a manual edit to one line item and rebuild all derived output.

        The edited job stays ``done``; a new version snapshot and audit event
        record who changed which item so the original run remains traceable.
        """
        job = self.get(job_id)
        if job is None:
            raise JobEditError("Job not found.", 404)
        with self._lock:
            if job.status != "done" or not job.data:
                raise JobEditError(
                    "Wait for the run to finish before editing line items.", 409
                )
            items = list(job.data.get("line_items") or [])
            if index < 0 or index >= len(items):
                raise JobEditError("Line item not found.", 404)

            original = dict(items[index])
            updated = dict(original)
            changed: List[str] = []
            for field in _EDITABLE_ITEM_FIELDS:
                if field not in changes:
                    continue
                value = _clean_item_text(changes.get(field))
                if value != _clean_item_text(original.get(field)):
                    changed.append(field)
                updated[field] = value

            new_uom = _clean_item_text(changes.get("uom")) if "uom" in changes else None
            if "uom" in changes and new_uom is None and "unit" in updated:
                updated.pop("unit", None)
                if "uom" not in changed:
                    changed.append("uom")
            if not changed:
                return job

            new_items = list(items)
            new_items[index] = updated
            new_data = dict(job.data)
            new_data["line_items"] = new_items
            label = (
                updated.get("item_name")
                or updated.get("item_number")
                or f"item {index + 1}"
            )
            fields = ", ".join(field.replace("_", " ") for field in changed)
            detail = f"Item {index + 1} ({label}) edited: {fields}"
            self._commit_item_change(
                job,
                new_data,
                reason="edit",
                action="line_items_edited",
                detail=detail,
                message="Line items updated",
                actor=actor,
            )
        return job

    def delete_line_item(self, job_id: str, index: int,
                         actor: Optional[str] = None) -> Job:
        """Remove one line item and rebuild all derived output."""
        job = self.get(job_id)
        if job is None:
            raise JobEditError("Job not found.", 404)
        with self._lock:
            if job.status != "done" or not job.data:
                raise JobEditError(
                    "Wait for the run to finish before deleting line items.", 409
                )
            items = list(job.data.get("line_items") or [])
            if index < 0 or index >= len(items):
                raise JobEditError("Line item not found.", 404)

            removed = items.pop(index)
            new_data = dict(job.data)
            new_data["line_items"] = items
            label = (
                removed.get("item_name")
                or removed.get("item_number")
                or f"item {index + 1}"
            )
            detail = f"Item {index + 1} ({label}) deleted"
            self._commit_item_change(
                job,
                new_data,
                reason="delete",
                action="line_item_deleted",
                detail=detail,
                message="Line item deleted",
                actor=actor,
            )
        return job

    def generate_email_draft(self, job_id: str, *, regenerate: bool = False,
                             mode: str = "pipeline", actor: Optional[str] = None) -> Job:
        """Create a draft from the current specification without changing it."""
        if mode not in {"scratch", "pipeline"}:
            raise JobEditError("Email draft mode must be 'scratch' or 'pipeline'.", 400)
        job = self.get(job_id)
        if job is None:
            raise JobEditError("Job not found.", 404)
        with self._lock:
            if job.status != "done" or not job.data:
                raise JobEditError(
                    "The specification must be complete before generating an email draft.",
                    409,
                )
            previous = job.email_draft
            if previous and not regenerate:
                return job
            draft = build_email_draft(job, mode=mode)
            if previous:
                uploaded = [
                    item for item in previous.get("available_attachments") or []
                    if item.get("kind") == "uploaded"
                ]
                draft["available_attachments"].extend(uploaded)
                draft["uploaded_attachments"] = [
                    item["id"] for item in uploaded
                ]
            job.email_draft = draft
            action = "email_draft_regenerated" if previous else "email_draft_created"
            version_tag = draft.get("source_version_tag") or "current specification"
            origin = (
                f"generated from {version_tag}"
                if mode == "pipeline"
                else "created blank for writing from scratch"
            )
            prior_id = f"; replaced draft {previous['id']}" if previous else ""
            self._audit(
                job,
                action,
                f"Email draft {draft['id']} {origin}{prior_id}",
                version=draft.get("source_version_id"),
                actor=actor,
                object_id=draft["id"],
            )
            history_store.save(job)
        return job

    def add_email_attachments(self, job_id: str, files: List,
                              actor: Optional[str] = None) -> Job:
        """Store user-selected files as optional email draft attachments."""
        job = self.get(job_id)
        if job is None:
            raise JobEditError("Job not found.", 404)
        with self._lock:
            if job.status != "done" or not job.email_draft:
                raise JobEditError("Create an email draft before adding attachments.", 409)
            destination = WORKSPACE_ROOT / job.id / "email_attachments"
            try:
                names = save_uploads(
                    files,
                    destination,
                    allowed_extensions=ALLOWED_EXTENSIONS,
                )
            except UploadValidationError as exc:
                raise JobEditError(str(exc), 400) from exc
            attachments = list(job.email_draft.get("available_attachments") or [])
            existing_ids = {item.get("id") for item in attachments}
            added = [
                {"id": f"uploaded:{name}", "name": name, "kind": "uploaded"}
                for name in names
                if f"uploaded:{name}" not in existing_ids
            ]
            job.email_draft["available_attachments"] = attachments + added
            job.email_draft["uploaded_attachments"] = list(
                dict.fromkeys(
                    list(job.email_draft.get("uploaded_attachments") or []) +
                    [item["id"] for item in added]
                )
            )
            job.email_draft["updated_at"] = datetime.now().isoformat(timespec="seconds")
            self._audit(
                job,
                "email_draft_attachment_added",
                f"{len(added)} attachment(s) added to email draft {job.email_draft['id']}",
                version=job.email_draft.get("source_version_id"),
                actor=actor,
                object_id=job.email_draft["id"],
            )
            history_store.save(job)
        return job

    def save_email_draft(self, job_id: str, values: Dict,
                         actor: Optional[str] = None) -> Job:
        """Save editable email fields and append draft-specific audit events."""
        job = self.get(job_id)
        if job is None:
            raise JobEditError("Job not found.", 404)
        with self._lock:
            if job.status != "done" or not job.email_draft:
                raise JobEditError("Generate an email draft before saving it.", 409)
            mode = values.get("mode", job.email_draft.get("mode", "scratch"))
            if mode not in {"scratch", "pipeline"}:
                raise JobEditError("Email draft mode must be 'scratch' or 'pipeline'.", 400)
            template_format = values.get(
                "template_format", job.email_draft.get("template_format", "formal")
            )
            if template_format not in {"formal", "custom"}:
                raise JobEditError("Email template format is invalid.", 400)

            draft = dict(job.email_draft)
            selected = list(dict.fromkeys(values.get("selected_attachments") or []))
            available = {
                item["id"] for item in draft.get("available_attachments") or []
            }
            unknown = [item for item in selected if item not in available]
            if unknown:
                raise JobEditError("One or more selected attachments are not available.", 400)

            updates = {
                "to": values.get("to", ""),
                "cc": values.get("cc", ""),
                "bcc": values.get("bcc", ""),
                "mode": mode,
                "subject": sanitize_email_text(values.get("subject", "")),
                "body": sanitize_email_text(values.get("body", "")),
                "template_format": template_format,
                "selected_attachments": selected,
                "updated_at": datetime.now().isoformat(timespec="seconds"),
            }
            if "custom_template" in values:
                updates["custom_template"] = sanitize_email_text(
                    values.get("custom_template") or ""
                )
            for key in (
                "composer_line_items",
                "composer_requirements",
                "composer_excluded_supplier_ids",
            ):
                if key in values:
                    value = values[key] or []
                    updates[key] = (
                        list(dict.fromkeys(value))[:100]
                        if key == "composer_excluded_supplier_ids"
                        else value
                    )
            if "composer_file_delivery_address" in values:
                updates["composer_file_delivery_address"] = (
                    values.get("composer_file_delivery_address") or ""
                )[:5000]
            if isinstance(values.get("summary"), dict):
                summary = dict(draft.get("summary") or {})
                summary.update(values["summary"])
                updates["summary"] = summary
            updates["body"] = sync_attachment_references(
                updates["body"],
                draft.get("available_attachments") or [],
                selected,
            )
            changed = any(draft.get(key) != value for key, value in updates.items()
                          if key != "updated_at")
            draft.update(updates)
            if changed:
                draft["edited"] = True
                self._audit(
                    job,
                    "email_draft_edited",
                    f"Email draft {draft['id']} edited",
                    version=draft.get("source_version_id"),
                    actor=actor,
                    object_id=draft["id"],
                )
            self._audit(
                job,
                "email_draft_saved",
                f"Email draft {draft['id']} saved",
                version=draft.get("source_version_id"),
                actor=actor,
                object_id=draft["id"],
            )
            job.email_draft = draft
            history_store.save(job)
        return job

    def _commit_item_change(self, job: Job, new_data: Dict, *, reason: str,
                            action: str, detail: str, message: str,
                            actor: Optional[str]) -> None:
        """Rebuild derived files, snapshot a version and persist one item change."""
        out = (
            Path(job.output_path)
            if job.output_path
            else WORKSPACE_ROOT / job.id / "specification_sheet.docx"
        )
        out.parent.mkdir(parents=True, exist_ok=True)
        tmp = out.with_name(f".{out.name}.{uuid.uuid4().hex}.tmp")
        try:
            new_data = rebuild_artifacts(new_data, str(tmp))
            os.replace(tmp, out)
        except Exception:
            try:
                tmp.unlink()
            except OSError:
                pass
            raise

        job.data = new_data
        job.output_path = str(out)
        version = self._snapshot_version(job, reason)
        self._update(job, message=message, log=detail)
        self._audit(
            job,
            action,
            detail,
            version=version["id"] if version else None,
            actor=actor,
        )
        history_store.save(job)

    def _snapshot_version(self, job: Job, reason: str) -> Optional[Dict]:
        """Copy a finished run's output files into an immutable, versioned folder.

        Returns a ``{id, tag, ts, reason, files, ...}`` summary, or None when
        the run produced no output file.
        """
        out = Path(job.output_path) if job.output_path else WORKSPACE_ROOT / job.id / "specification_sheet.docx"
        wdir = out.parent
        if not wdir.is_dir() or not out.exists():
            return None
        with self._lock:
            n = max((v["id"] for v in job.versions), default=0) + 1
        vdir = wdir / "versions" / f"v{n:02d}"
        vdir.mkdir(parents=True, exist_ok=True)
        copied: List[str] = []
        for f in sorted(wdir.iterdir()):
            if f.is_file() and f.name != "job.json":
                try:
                    shutil.copy2(f, vdir / f.name)
                    copied.append(f.name)
                except Exception:
                    continue
        version = {
            "id": n,
            "tag": f"v{n:02d}",
            "ts": datetime.now().isoformat(timespec="seconds"),
            "reason": reason,
            "files": copied,
            "files_processed": (job.data or {}).get("files_processed", 0),
            "line_items_count": (job.data or {}).get("line_items_count", 0),
        }
        with self._lock:
            job.versions.append(version)
        return version

    def _audit(self, job: Job, action: str, detail: str = "",
               version: Optional[int] = None, actor: Optional[str] = None,
               object_id: Optional[str] = None):
        """Append an immutable event to a job's audit trail."""
        event = {
            "ts": datetime.now().isoformat(timespec="seconds"),
            "actor": actor or "system",
            "action": action,
            "detail": detail,
        }
        if version is not None:
            event["version"] = version
        if object_id is not None:
            event["object_id"] = object_id
        with self._lock:
            job.audit.append(event)

    def version_zip(self, job_id: str, n: int) -> Optional[Path]:
        """Return (creating on demand) the zip snapshot for one version, or None."""
        vdir = WORKSPACE_ROOT / job_id / "versions" / f"v{n:02d}"
        if not vdir.is_dir():
            return None
        zip_path = vdir.parent / f"v{n:02d}.zip"
        if not zip_path.exists():
            try:
                with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:
                    for f in sorted(vdir.iterdir()):
                        if f.is_file():
                            z.write(f, arcname=f"{vdir.name}/{f.name}")
            except Exception:
                return None
        return zip_path

    def email_attachment_file(self, job_id: str, attachment_id: str) -> Optional[tuple[Path, str]]:
        """Resolve an available email attachment and its download name."""
        job = self.get(job_id)
        if job is None or not job.email_draft:
            return None
        option = next(
            (item for item in job.email_draft.get("available_attachments") or []
             if item.get("id") == attachment_id),
            None,
        )
        if not option:
            return None
        kind = option.get("kind")
        name = option.get("name") or attachment_id
        if kind in ("uploaded", "source") and Path(name).name != name:
            return None
        if kind == "specification":
            source = Path(job.output_path) if job.output_path else WORKSPACE_ROOT / job_id / "specification_sheet.docx"
            if not str(name).lower().endswith(".docx"):
                name = f"{name}.docx"
        elif kind == "uploaded":
            source = WORKSPACE_ROOT / job_id / "email_attachments" / name
        elif kind == "source":
            source = UPLOAD_ROOT / job_id / name
        else:
            return None
        return (source, Path(name).name) if source.is_file() else None

    def email_attachment_zip(self, job_id: str, selected_ids: List[str]) -> Optional[bytes]:
        """Bundle selected email draft documents into a ZIP byte archive."""
        buffer = io.BytesIO()
        added_names = set()
        with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
            for attachment_id in dict.fromkeys(selected_ids):
                attachment = self.email_attachment_file(job_id, attachment_id)
                if attachment is None:
                    continue
                source, base = attachment
                if base in added_names:
                    stem = Path(base).stem
                    suffix = Path(base).suffix
                    base = f"{stem}-{len(added_names)}{suffix}"
                added_names.add(base)
                archive.write(source, arcname=base)

        if not added_names:
            return None
        return buffer.getvalue()

    def _update(self, job: Job, log: Optional[str] = None, **fields):
        """Thread-safely set job fields and optionally append a timestamped log."""
        with self._lock:
            for key, val in fields.items():
                if val is not None:
                    setattr(job, key, val)
            if log:
                job.logs.append({"ts": datetime.now().strftime("%H:%M:%S"), "message": log})

    def get(self, job_id: str) -> Optional[Job]:
        """Look up a live job, or rebuild one from persisted history."""
        with self._lock:
            job = self._jobs.get(job_id)
        if job is not None:
            return job
        with self._lock:
            if job_id in self._jobs:
                return self._jobs[job_id]
            record = history_store.load(job_id)
            if record is None:
                return None
            loaded = Job.from_record(record)
            if loaded.status in ("queued", "running"):
                loaded.status = "error"
                loaded.stage = "interrupted"
                loaded.message = "This run was interrupted by a server restart. Retry to process the uploaded files."
                loaded.error = loaded.message
                history_store.save(loaded)
            self._jobs[job_id] = loaded
        return loaded

    def owned_by(self, job_id: str, owner: Optional[str]) -> bool:
        """Whether a job belongs to the given owner (admins pass owner=None)."""
        if owner is None:
            return True
        job = self.get(job_id)
        return job is not None and job.owner == owner

    def history(self, owner: Optional[str] = None) -> List[Dict]:
        """Return the persisted history index (newest first), scoped to an owner."""
        for entry in history_store.list(owner):
            if entry.get("status") in ("queued", "running"):
                self.get(entry["id"])
        return history_store.list(owner)

    def retry_interrupted(self, job_id: str, api_key: Optional[str] = None,
                          provider: Optional[str] = None) -> Job:
        """Retry an interrupted run using its saved inputs and settings."""
        with self._lock:
            job = self.get(job_id)
            if job is None or job.stage != "interrupted" or job.status != "error":
                raise JobEditError("Only interrupted runs can be retried.", status_code=409)
            upload_dir = UPLOAD_ROOT / job.id
            if not upload_dir.is_dir() or any(not (upload_dir / name).is_file() for name in job.files):
                raise JobEditError("The original uploaded files are unavailable. Start a new run.")
            record = history_store.load(job.id)
            if record is None:
                raise JobEditError("The saved run is unavailable.")
            cfg = job.config or {}
            old_message, old_error = job.message, job.error
            job.status, job.stage, job.message, job.error = "queued", "queued", "Retry queued", None
            try:
                history_store.save(job)
            except HistoryStorageError:
                job.status, job.stage = "error", "interrupted"
                job.message, job.error = old_message, old_error
                raise
            try:
                if job.data:
                    self._pool.submit(self._run_incremental, job, cfg, record, api_key, provider)
                else:
                    output_path = WORKSPACE_ROOT / job.id / "specification_sheet.docx"
                    self._pool.submit(
                        self._run, job, str(upload_dir), str(output_path),
                        cfg.get("model"), cfg.get("include_images", True),
                        cfg.get("pattern", "*"), cfg.get("skip_files"), api_key, provider,
                    )
            except Exception:
                job.status, job.stage = "error", "interrupted"
                job.message, job.error = old_message, old_error
                history_store.save(job)
                raise
            return job

    def delete(self, job_id: str, owner: Optional[str] = None) -> bool:
        """Drop a job from memory and disk, if the owner is allowed to."""
        if not self.owned_by(job_id, owner):
            return False
        with self._lock:
            self._jobs.pop(job_id, None)
        return history_store.delete(job_id)

    def rename(self, job_id: str, title: str, owner: Optional[str] = None) -> Optional[Dict]:
        """Rename a saved history entry; returns the updated entry or None."""
        if not self.owned_by(job_id, owner):
            return None
        return history_store.rename(job_id, title)


job_manager = JobManager()
