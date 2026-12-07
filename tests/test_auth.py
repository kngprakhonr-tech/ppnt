import os
import urllib.parse
import unittest
from unittest.mock import patch

import app as backend


class AuthTests(unittest.TestCase):
    def setUp(self):
        self.client = backend.app.test_client()

    def test_login_page_is_separate_and_renders_google_and_create_account_copy(self):
        response = self.client.get("/login")
        self.assertEqual(response.status_code, 200)
        self.assertIn("Continue with Google", response.get_data(as_text=True))
        self.assertIn("creates your account", response.get_data(as_text=True))

    def test_google_start_uses_supabase_pkce_and_callback_state(self):
        with patch.dict(os.environ, {"SUPABASE_ANON_KEY": "test-publishable-key"}):
            response = self.client.get("/auth/google")
        self.assertEqual(response.status_code, 302)
        target = urllib.parse.urlparse(response.location)
        query = urllib.parse.parse_qs(target.query)
        self.assertEqual(query["provider"], ["google"])
        self.assertEqual(query["code_challenge_method"], ["s256"])
        callback = urllib.parse.urlparse(query["redirect_to"][0])
        self.assertEqual(callback.path, "/auth/callback")
        with self.client.session_transaction() as current:
            self.assertEqual(urllib.parse.parse_qs(callback.query)["state"][0], current["oauth_state"])
            self.assertTrue(current["oauth_verifier"])

    def test_callback_exchanges_code_and_stores_tokens_server_side(self):
        with patch.dict(os.environ, {"SUPABASE_ANON_KEY": "test-publishable-key"}):
            with self.client.session_transaction() as current:
                current["oauth_state"] = "state-for-test"
                current["oauth_verifier"] = "verifier-for-test"
            with patch.object(backend, "auth_json_request", return_value={
                "access_token": "access-test", "refresh_token": "refresh-test", "expires_in": 3600,
                "user": {"id": "user-1", "email": "person@example.test"},
            }) as exchange:
                response = self.client.get("/auth/callback?code=auth-code&state=state-for-test")
                self.assertEqual(response.status_code, 302)
                exchange.assert_called_once_with("/auth/v1/token?grant_type=pkce", {
                    "auth_code": "auth-code", "code_verifier": "verifier-for-test",
                }, "test-publishable-key")
                me = self.client.get("/auth/me")
                self.assertTrue(me.get_json()["authenticated"])
                self.assertEqual(me.get_json()["user"]["email"], "person@example.test")

    def test_callback_rejects_invalid_state_without_token_exchange(self):
        with patch.dict(os.environ, {"SUPABASE_ANON_KEY": "test-publishable-key"}):
            with self.client.session_transaction() as current:
                current["oauth_state"] = "expected"
                current["oauth_verifier"] = "verifier"
            with patch.object(backend, "auth_json_request") as exchange:
                response = self.client.get("/auth/callback?code=auth-code&state=wrong")
        error_message = urllib.parse.parse_qs(urllib.parse.urlparse(response.location).query)["error"][0]
        self.assertIn("Sign-in verification failed", error_message)
        exchange.assert_not_called()


if __name__ == "__main__":
    unittest.main()
