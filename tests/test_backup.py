import json
import tempfile
import unittest
from pathlib import Path

from server.backup import MANIFEST, create_backup, restore_backup


class BackupTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.app = self.root / "app"
        (self.app / "server").mkdir(parents=True)
        (self.app / "server" / "app.py").write_text("", encoding="utf-8")
        (self.app / "data" / "jobs").mkdir(parents=True)
        (self.app / "data" / "jobs" / "sample.txt").write_text("synthetic", encoding="utf-8")
        (self.app / "outputs").mkdir()
        (self.app / "outputs" / "result.txt").write_text("output", encoding="utf-8")
        (self.app / ".env").write_text("AUTH_SECRET=synthetic", encoding="utf-8")
        self.backup = self.root / "backup"

    def test_round_trip_and_no_overwrite(self):
        self.assertEqual(create_backup(self.app, self.backup), 3)
        restored = self.root / "restored"
        self.assertEqual(restore_backup(self.backup, restored), 3)
        self.assertEqual((restored / "data" / "jobs" / "sample.txt").read_text(), "synthetic")
        self.assertEqual((restored / ".env").read_text(), "AUTH_SECRET=synthetic")
        with self.assertRaises(FileExistsError):
            restore_backup(self.backup, restored)
        with self.assertRaises(ValueError):
            create_backup(self.app, self.app / "backup")

    def test_corruption_and_path_traversal_are_rejected_before_restore(self):
        create_backup(self.app, self.backup)
        (self.backup / "data" / "jobs" / "sample.txt").write_text("changed")
        with self.assertRaisesRegex(ValueError, "verification failed"):
            restore_backup(self.backup, self.root / "restored")
        self.assertFalse((self.root / "restored").exists())
        (self.backup / MANIFEST).write_text(
            json.dumps({"version": 1, "files": [{"path": "data/../../escaped", "sha256": "x"}]})
        )
        with self.assertRaisesRegex(ValueError, "Invalid backup file path"):
            restore_backup(self.backup, self.root / "restored")
        self.assertFalse((self.root / "restored").exists())


if __name__ == "__main__":
    unittest.main()
