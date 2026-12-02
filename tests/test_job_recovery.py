import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from fastapi.testclient import TestClient

from server import app as app_module
from server.history import HistoryStorageError, HistoryStore
from server.jobs import Job, JobEditError, JobManager


class JobRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.uploads = root / "uploads"
        self.workspaces = root / "workspaces"
        self.store = HistoryStore(self.workspaces, root / "history.json")
        for target, value in (
            ("server.jobs.history_store", self.store),
            ("server.jobs.UPLOAD_ROOT", self.uploads),
            ("server.jobs.WORKSPACE_ROOT", self.workspaces),
        ):
            patcher = patch(target, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def interrupted_job(self, data=None):
        job = Job(
            id="run1", status="running", owner="owner1", files=["tender.pdf"],
            config={"model": "model", "provider": "gemini", "pattern": "*", "processed": {}},
            data=data,
        )
        self.store.save(job)
        folder = self.uploads / job.id
        folder.mkdir(parents=True)
        (folder / "tender.pdf").write_bytes(b"test")
        return job

    def test_restart_marks_running_job_and_retry_queues_original_files(self):
        self.interrupted_job()
        manager = JobManager(max_workers=1)
        self.addCleanup(manager._pool.shutdown)
        entry = manager.history("owner1")[0]
        self.assertEqual(entry["stage"], "interrupted")
        self.assertEqual(manager.get("run1").status, "error")
        self.assertEqual(manager.history("other"), [])
        with patch.object(manager._pool, "submit") as submit:
            job = manager.retry_interrupted("run1", api_key="temporary-key", provider="gemini")
            self.assertEqual(job.status, "queued")
            self.assertEqual(submit.call_args.args[0], manager._run)
            self.assertEqual(self.store.load("run1")["status"], "queued")
            self.assertNotIn("temporary-key", (self.workspaces / "run1" / "job.json").read_text())
            with self.assertRaises(JobEditError):
                manager.retry_interrupted("run1")

    def test_incremental_retry_preserves_previous_data(self):
        self.interrupted_job(data={"line_items": [{"item_name": "Pump"}]})
        manager = JobManager(max_workers=1)
        self.addCleanup(manager._pool.shutdown)
        manager.get("run1")
        with patch.object(manager._pool, "submit") as submit:
            manager.retry_interrupted("run1")
        self.assertEqual(submit.call_args.args[0], manager._run_incremental)
        self.assertEqual(submit.call_args.args[3]["data"]["line_items"][0]["item_name"], "Pump")

    def test_retry_rejects_missing_uploads_without_queuing(self):
        self.interrupted_job()
        (self.uploads / "run1" / "tender.pdf").unlink()
        manager = JobManager(max_workers=1)
        self.addCleanup(manager._pool.shutdown)
        manager.get("run1")
        with self.assertRaisesRegex(JobEditError, "unavailable"):
            manager.retry_interrupted("run1")
        self.assertEqual(self.store.load("run1")["stage"], "interrupted")

    def test_submit_failure_keeps_retryable_state_on_disk(self):
        self.interrupted_job()
        manager = JobManager(max_workers=1)
        self.addCleanup(manager._pool.shutdown)
        manager.get("run1")
        with patch.object(manager._pool, "submit", side_effect=RuntimeError("pool closed")):
            with self.assertRaisesRegex(RuntimeError, "pool closed"):
                manager.retry_interrupted("run1")
        self.assertEqual(manager.get("run1").stage, "interrupted")
        self.assertEqual(self.store.load("run1")["stage"], "interrupted")

    def test_incremental_save_failure_does_not_leave_live_job_queued(self):
        self.interrupted_job(data={"line_items": [{"item_name": "Pump"}]})
        manager = JobManager(max_workers=1)
        self.addCleanup(manager._pool.shutdown)
        job = manager.get("run1")
        job.status, job.stage = "done", "done"
        with patch("server.jobs.save_uploads", return_value=["new.pdf"]), \
             patch.object(self.store, "save", side_effect=HistoryStorageError("disk full")):
            with self.assertRaises(HistoryStorageError):
                manager.add_and_reprocess("run1", [object()])
        self.assertEqual(job.status, "error")
        self.assertEqual(job.stage, "interrupted")

    def test_retry_api_checks_ownership_and_personal_key(self):
        self.interrupted_job()
        manager = JobManager(max_workers=1)
        self.addCleanup(manager._pool.shutdown)
        user = {"id": "other", "role": "user"}
        app_module.app.dependency_overrides[app_module.current_user] = lambda: user
        self.addCleanup(app_module.app.dependency_overrides.pop, app_module.current_user, None)
        client = TestClient(app_module.app)
        self.addCleanup(client.close)
        with patch.object(app_module, "job_manager", manager), \
             patch.object(app_module, "user_from_token", return_value=user), \
             patch.object(app_module.user_store, "api_key", return_value=None), \
             patch.object(manager._pool, "submit") as submit:
            response = client.post("/api/jobs/run1/retry")
            self.assertEqual(response.status_code, 404)
            user["id"] = "owner1"
            response = client.post("/api/jobs/run1/retry")
            self.assertEqual(response.status_code, 403)
            submit.assert_not_called()
        self.assertEqual(manager.get("run1").stage, "interrupted")
