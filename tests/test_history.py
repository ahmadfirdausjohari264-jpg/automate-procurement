import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from fastapi.testclient import TestClient

from server import app as app_module
from server.history import HistoryStorageError, HistoryStore
from server.jobs import Job


class HistoryStorageTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.store = HistoryStore(root / "workspaces", root / "history.json")

    def test_write_failure_is_reported_without_publishing_index(self):
        with patch("server.history.os.replace", side_effect=OSError("disk full")):
            with self.assertRaises(HistoryStorageError):
                self.store.save(Job(id="one"))
        self.assertEqual(self.store.list(), [])
        self.assertFalse(self.store.index_path.exists())

    def test_index_failure_is_reported_without_updating_memory(self):
        with patch.object(self.store, "_write_index", side_effect=HistoryStorageError("disk full")):
            with self.assertRaises(HistoryStorageError):
                self.store.save(Job(id="one"))
        self.assertEqual(self.store.list(), [])
        self.assertIsNone(self.store.load("one"))

    def test_failed_index_write_preserves_previous_record(self):
        self.store.save(Job(id="one", status="done"))
        with patch.object(self.store, "_write_index", side_effect=HistoryStorageError("disk full")):
            with self.assertRaises(HistoryStorageError):
                self.store.save(Job(id="one", status="queued"))
        self.assertEqual(self.store.load("one")["status"], "done")

    def test_corrupt_index_is_not_treated_as_empty_history(self):
        self.store.index_path.write_text("{", encoding="utf-8")
        with self.assertLogs("server.history", level="ERROR"):
            broken = HistoryStore(self.store.workspace_root, self.store.index_path)
        with self.assertRaises(HistoryStorageError):
            broken.list()

    def test_failed_index_write_during_delete_preserves_workspace(self):
        self.store.save(Job(id="one", status="done"))
        with patch.object(self.store, "_write_index", side_effect=HistoryStorageError("disk full")):
            with self.assertRaises(HistoryStorageError):
                self.store.delete("one")
        self.assertIsNotNone(self.store.load("one"))
        self.assertEqual(self.store.list()[0]["id"], "one")

    def test_save_rename_and_reload(self):
        self.store.save(Job(id="one", status="done", files=["tender.pdf"]))
        self.store.rename("one", "New title")
        reloaded = HistoryStore(self.store.workspace_root, self.store.index_path)
        self.assertEqual(reloaded.list()[0]["title"], "New title")
        self.assertEqual(reloaded.load("one")["title"], "New title")
        json.loads(self.store.index_path.read_text(encoding="utf-8"))

    def test_api_reports_storage_failure(self):
        app_module.app.dependency_overrides[app_module.current_user] = lambda: {"id": "owner"}
        self.addCleanup(app_module.app.dependency_overrides.pop, app_module.current_user, None)
        client = TestClient(app_module.app)
        self.addCleanup(client.close)
        with patch.object(app_module, "user_from_token", return_value={"id": "owner"}), \
             patch.object(app_module.job_manager, "history", side_effect=HistoryStorageError("private path")), \
             self.assertLogs("server.app", level="ERROR"):
            response = client.get("/api/history")
        self.assertEqual(response.status_code, 503)
        self.assertIn("History storage failed", response.json()["detail"])
        self.assertNotIn("private path", response.text)
