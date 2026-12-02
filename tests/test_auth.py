import time
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import jwt
from fastapi.testclient import TestClient

from server import auth
from server import app as app_module


class AuthenticationTests(unittest.TestCase):
    def setUp(self):
        self.directory = TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.store = auth.UserStore(Path(self.directory.name) / "users.json")
        self.store_patch = patch.object(app_module, "user_store", self.store)
        self.auth_store_patch = patch.object(auth, "user_store", self.store)
        self.store_patch.start()
        self.auth_store_patch.start()
        self.addCleanup(self.store_patch.stop)
        self.addCleanup(self.auth_store_patch.stop)
        self.throttle_patch = patch.object(app_module, "registration_throttle", auth.LoginThrottle())
        self.throttle_patch.start()
        self.addCleanup(self.throttle_patch.stop)
        self.client = TestClient(app_module.app)
        self.addCleanup(self.client.close)

    def test_registration_validates_password_and_creates_regular_user(self):
        for password, confirmation in [
            ("short1", "short1"), ("abcdefgh", "abcdefgh"),
            ("12345678", "12345678"), ("Password1", "Password2"),
        ]:
            response = self.client.post("/api/auth/register", json={
                "username": "new-user", "password": password, "confirm_password": confirmation,
            })
            self.assertEqual(response.status_code, 400)
            self.assertEqual(response.json()["detail"], "Incorrect password please re-enter")
        response = self.client.post("/api/auth/register", json={
            "username": "new-user", "password": "Password1", "confirm_password": "Password1",
            "role": "admin",
        })
        self.assertEqual(response.status_code, 201)
        self.assertEqual(self.store.authenticate("new-user", "Password1")["role"], "user")
        self.assertEqual(self.client.get("/api/auth/me").status_code, 401)
        self.assertEqual(self.client.post("/api/auth/register", json={
            "username": "NEW-USER", "password": "Password1", "confirm_password": "Password1",
        }).status_code, 400)
        self.assertIsNotNone(auth.UserStore(self.store.path).authenticate("new-user", "Password1"))

    def test_old_long_lived_tokens_are_rejected_at_midnight(self):
        now = int(time.time())
        midnight = datetime.combine(datetime.fromtimestamp(now).date(), datetime.min.time())
        boundary = int(midnight.timestamp())
        issued = boundary - 1
        user = self.store.create("test-user", "Password1")
        payload = {
            "sub": user["id"], "ver": user["token_version"],
            "iat": issued, "exp": now + 86400,
        }
        token = jwt.encode(payload, auth._secret(), algorithm="HS256")
        self.client.cookies.set(auth.COOKIE_NAME, token)
        with patch.object(auth.time, "time", return_value=boundary - 1):
            self.assertIsNotNone(auth.decode_token(token))
            self.assertEqual(self.client.get("/api/auth/me").json()["expires_at"], boundary)
        with patch.object(auth.time, "time", return_value=boundary):
            self.assertIsNone(auth.decode_token(token))
            self.assertEqual(self.client.get("/api/auth/me").status_code, 401)
            self.assertEqual(self.client.get("/api/users").status_code, 401)

    def test_tokens_expire_at_next_server_local_midnight(self):
        today = datetime.now().date()
        midnight = datetime.combine(today, datetime.min.time())
        next_midnight = datetime.combine(today + timedelta(days=1), datetime.min.time())
        for issued in (midnight, midnight + timedelta(hours=12), next_midnight - timedelta(seconds=1)):
            timestamp = int(issued.timestamp())
            token = auth.make_token({"id": "test", "username": "test"}, issued_at=timestamp)
            payload = jwt.decode(token, auth._secret(), algorithms=["HS256"], options={
                "verify_exp": False, "verify_iat": False,
            })
            self.assertEqual(payload["exp"], int(next_midnight.timestamp()))
        self.assertEqual(auth.session_expiry(int(midnight.timestamp()), int(midnight.timestamp()) + 60),
                         int(midnight.timestamp()) + 60)

    def test_login_me_and_admin_password_reset_keep_original_expiry(self):
        user = self.store.create("admin", "Password1", role="admin")
        response = self.client.post("/api/auth/login", json={"username": "admin", "password": "Password1"})
        self.assertEqual(response.status_code, 200)
        expires_at = response.json()["expires_at"]
        payload = auth.decode_token(self.client.cookies.get(auth.COOKIE_NAME))
        self.assertEqual(expires_at, auth.session_expiry(payload["iat"]))
        self.assertEqual(self.client.get("/api/auth/me").json()["expires_at"], expires_at)
        response = self.client.post(f"/api/users/{user['id']}/password", json={"password": "Password2"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.client.get("/api/auth/me").json()["expires_at"], expires_at)

    def test_registration_storage_failure_does_not_create_account(self):
        with patch.object(self.store, "_write", side_effect=OSError("disk error")):
            with self.assertRaises(OSError):
                self.store.create("new-user", "Password1")
        self.assertIsNone(self.store.authenticate("new-user", "Password1"))


if __name__ == "__main__":
    unittest.main()
