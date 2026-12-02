import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from fastapi.testclient import TestClient

from server import app as app_module
from server.ai_providers import EmptyAIResponseError, ProviderClient


class AssistantTests(unittest.TestCase):
    def setUp(self):
        self.user = {"id": "person", "role": "user"}
        app_module.app.dependency_overrides[app_module.current_user] = lambda: self.user
        self.addCleanup(app_module.app.dependency_overrides.pop, app_module.current_user, None)
        patcher = patch.object(app_module, "user_from_token", return_value=self.user)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.client = TestClient(app_module.app)
        self.addCleanup(self.client.close)

    def test_requires_personal_gemini_key_and_never_uses_server_key(self):
        with patch.object(app_module.user_store, "api_key", return_value=None), \
             patch.object(app_module, "ProviderClient") as provider:
            response = self.client.post("/api/assistant/chat", json={"messages": [{"role": "user", "text": "Hello"}]})
        self.assertEqual(response.status_code, 403)
        provider.assert_not_called()

    def test_requires_an_authenticated_session(self):
        with patch.object(app_module, "user_from_token", return_value=None), \
             patch.object(app_module, "ProviderClient") as provider:
            response = self.client.post("/api/assistant/chat", json={"messages": [{"role": "user", "text": "Hello"}]})
        self.assertEqual(response.status_code, 401)
        provider.assert_not_called()

    def test_sends_only_supplied_text_with_users_key_and_gemini_model(self):
        messages = [
            {"role": "user", "text": "What is a valve?"},
            {"role": "assistant", "text": "A device controlling flow."},
            {"role": "user", "text": "Explain more."},
        ]
        with patch.object(app_module.user_store, "api_key", return_value="personal-test-key") as key, \
             patch.object(app_module.user_store, "model_for", return_value="test-model") as model, \
             patch.object(app_module, "ProviderClient") as provider:
            provider.return_value.generate_chat.return_value = "A valve controls flow."
            response = self.client.post("/api/assistant/chat", json={"messages": messages})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"reply": "A valve controls flow."})
        key.assert_called_once_with("person", "gemini")
        model.assert_called_once_with("person", "gemini")
        provider.assert_called_once_with(provider="gemini", api_key="personal-test-key", model="test-model", timeout_ms=60000)
        provider.return_value.generate_chat.assert_called_once_with([(m["role"], m["text"]) for m in messages])

    def test_rejects_invalid_conversations_without_provider_call(self):
        invalid = [
            [{"role": "assistant", "text": "Hello"}],
            [{"role": "user", "text": "   "}],
            [{"role": "user", "text": "Hello"}, {"role": "user", "text": "Again"}],
            [{"role": "user", "text": "x" * 12001}],
            [{"role": "user" if i % 2 == 0 else "assistant", "text": "x" * 12000} for i in range(5)],
            [{"role": "user" if i % 2 == 0 else "assistant", "text": "x"} for i in range(23)],
        ]
        with patch.object(app_module, "ProviderClient") as provider:
            for messages in invalid:
                self.assertIn(self.client.post("/api/assistant/chat", json={"messages": messages}).status_code, (400, 422))
        provider.assert_not_called()

    def test_quota_and_empty_reply_are_visible_without_leaking_provider_errors(self):
        class QuotaError(Exception):
            code = 429

        with patch.object(app_module.user_store, "api_key", return_value="personal-test-key"), \
             patch.object(app_module.user_store, "model_for", return_value=None), \
             patch.object(app_module, "ProviderClient") as provider:
            provider.return_value.generate_chat.side_effect = QuotaError("private message")
            with self.assertLogs("server.app", level="ERROR") as logs:
                response = self.client.post("/api/assistant/chat", json={"messages": [{"role": "user", "text": "Hello"}]})
            self.assertEqual(response.status_code, 429)
            self.assertNotIn("private message", response.text + str(logs.output))
            provider.return_value.generate_chat.side_effect = EmptyAIResponseError()
            response = self.client.post("/api/assistant/chat", json={"messages": [{"role": "user", "text": "Hello"}]})
            self.assertEqual(response.status_code, 502)
            self.assertIn("no text", response.json()["detail"])

    def test_gemini_adapter_uses_chat_roles_and_closes_client(self):
        sdk = Mock()
        sdk.models.generate_content.return_value = SimpleNamespace(text=" Answer ")
        client = ProviderClient(provider="gemini", api_key="test-key", model="test-model")
        with patch.object(client, "_get_client", return_value=sdk):
            self.assertEqual(client.generate_chat([("user", "Question"), ("assistant", "Previous"), ("user", "More")]), "Answer")
        args = sdk.models.generate_content.call_args.kwargs
        self.assertEqual([item.role for item in args["contents"]], ["user", "model", "user"])
        self.assertEqual([item.parts[0].text for item in args["contents"]], ["Question", "Previous", "More"])
        self.assertEqual(args["model"], "test-model")
        sdk.close.assert_called_once()


if __name__ == "__main__":
    unittest.main()
