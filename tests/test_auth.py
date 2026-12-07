import os
import time
import unittest
from unittest.mock import Mock, patch

os.environ["PPNT_TESTING"] = "1"
os.environ["FIREBASE_DATABASE_URL"] = ""

import app as backend


class AuthTests(unittest.TestCase):
    def setUp(self):
        self.client = backend.app.test_client()

    def test_login_page_is_separate_and_shows_setup_help_when_unconfigured(self):
        with patch.dict(os.environ, {
            "FIREBASE_API_KEY": "",
            "FIREBASE_AUTH_DOMAIN": "",
            "FIREBASE_PROJECT_ID": "",
            "FIREBASE_APP_ID": "",
        }, clear=False):
            response = self.client.get("/login")
        html = response.get_data(as_text=True)
        self.assertEqual(response.status_code, 200)
        self.assertIn("Continue with Google", html)
        self.assertIn("Add the Firebase web app settings", html)
        self.assertNotIn("supabase", html.lower())

    def test_login_page_passes_only_public_firebase_web_config(self):
        settings = {
            "FIREBASE_API_KEY": "public-api-key",
            "FIREBASE_AUTH_DOMAIN": "ppnt-example.firebaseapp.com",
            "FIREBASE_PROJECT_ID": "ppnt-example",
            "FIREBASE_APP_ID": "1:web:abc123",
        }
        with patch.dict(os.environ, settings, clear=False):
            response = self.client.get("/login")
        html = response.get_data(as_text=True)
        self.assertEqual(response.status_code, 200)
        self.assertIn("firebasejs/13.4.0/firebase-auth.js", html)
        self.assertIn("ppnt-example.firebaseapp.com", html)
        self.assertIn("createServerSession", html)
        self.assertNotIn("GOOGLE_APPLICATION_CREDENTIALS", html)

    def test_old_google_route_opens_the_firebase_login_page(self):
        response = self.client.get("/auth/google")
        self.assertEqual(response.status_code, 302)
        self.assertEqual(response.location, "/login")

    def test_session_endpoint_verifies_firebase_token_and_sets_http_only_cookie(self):
        fake_auth = Mock()
        fake_auth.verify_id_token.return_value = {
            "uid": "user-1", "email": "person@example.test", "name": "PPNT User", "auth_time": int(time.time()),
        }
        fake_auth.create_session_cookie.return_value = "signed-session-cookie"
        with patch.object(backend, "firebase_services", return_value=(fake_auth, None, None)):
            response = self.client.post("/auth/session", json={"idToken": "valid-firebase-id-token"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json()["user"]["uid"], "user-1")
        self.assertIn("ppnt_firebase_session=signed-session-cookie", response.headers["Set-Cookie"])
        self.assertIn("HttpOnly", response.headers["Set-Cookie"])
        fake_auth.verify_id_token.assert_called_once_with("valid-firebase-id-token", check_revoked=True)

    def test_session_endpoint_rejects_missing_or_invalid_token(self):
        self.assertEqual(self.client.post("/auth/session", json={}).status_code, 400)
        fake_auth = Mock()
        fake_auth.verify_id_token.side_effect = ValueError("invalid token")
        with patch.object(backend, "firebase_services", return_value=(fake_auth, None, None)):
            response = self.client.post("/auth/session", json={"idToken": "not-valid"})
        self.assertEqual(response.status_code, 401)

    def test_session_endpoint_requires_recent_sign_in(self):
        fake_auth = Mock()
        fake_auth.verify_id_token.return_value = {
            "uid": "user-1", "email": "person@example.test", "auth_time": int(time.time()) - 600,
        }
        with patch.object(backend, "firebase_services", return_value=(fake_auth, None, None)):
            response = self.client.post("/auth/session", json={"idToken": "old-firebase-id-token"})
        self.assertEqual(response.status_code, 401)
        fake_auth.create_session_cookie.assert_not_called()

    def test_current_user_requires_and_verifies_firebase_cookie(self):
        self.assertFalse(self.client.get("/auth/me").get_json()["authenticated"])
        fake_auth = Mock()
        fake_auth.verify_session_cookie.return_value = {
            "uid": "user-2", "email": "signed@example.test", "name": "Signed User",
        }
        self.client.set_cookie(backend.FIREBASE_SESSION_COOKIE, "valid-cookie")
        with patch.object(backend, "firebase_services", return_value=(fake_auth, None, None)):
            response = self.client.get("/auth/me")
        self.assertTrue(response.get_json()["authenticated"])
        self.assertEqual(response.get_json()["user"]["email"], "signed@example.test")
        fake_auth.verify_session_cookie.assert_called_once_with("valid-cookie", check_revoked=True)

    def test_logout_clears_the_server_cookie(self):
        response = self.client.post("/auth/logout")
        self.assertEqual(response.status_code, 200)
        self.assertIn("ppnt_firebase_session=;", response.headers["Set-Cookie"])


if __name__ == "__main__":
    unittest.main()
