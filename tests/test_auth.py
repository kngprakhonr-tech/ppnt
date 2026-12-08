import os
import urllib.parse
import unittest
from unittest.mock import patch

import app as backend


class AuthTests(unittest.TestCase):
    def setUp(self):
        self.client = backend.app.test_client()
        backend.RATE_HITS.clear()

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

    def _csrf(self):
        self.client.get("/login")
        with self.client.session_transaction() as current:
            return current["csrf_token"]


class EmailAuthTests(AuthTests):
    SESSION = {"access_token": "access-test", "refresh_token": "refresh-test", "expires_in": 3600,
               "user": {"id": "user-2", "email": "person@example.test"}}

    def setUp(self):
        super().setUp()
        env = patch.dict(os.environ, {"SUPABASE_ANON_KEY": "test-publishable-key"})
        env.start()
        self.addCleanup(env.stop)

    def test_login_page_shows_email_forms_with_csrf(self):
        page = self.client.get("/login").get_data(as_text=True)
        self.assertIn('action="/auth/login"', page)
        self.assertIn('name="csrf_token"', page)
        self.assertIn('action="/auth/signup"', self.client.get("/login?mode=signup").get_data(as_text=True))
        self.assertIn('action="/auth/forgot"', self.client.get("/login?mode=forgot").get_data(as_text=True))

    def test_form_post_without_csrf_is_rejected(self):
        with patch.object(backend, "auth_json_request") as call:
            response = self.client.post("/auth/login", data={"email": "person@example.test", "password": "longpassword"})
        self.assertIn("form+expired", response.location)
        call.assert_not_called()

    def test_password_login_with_form_creates_session(self):
        token = self._csrf()
        with patch.object(backend, "auth_json_request", return_value=self.SESSION) as call:
            response = self.client.post("/auth/login", data={"csrf_token": token, "email": " Person@Example.test ", "password": "longpassword"})
        self.assertEqual(response.status_code, 302)
        self.assertIn("signed_in=1", response.location)
        call.assert_called_once_with("/auth/v1/token?grant_type=password",
                                     {"email": "person@example.test", "password": "longpassword"}, "test-publishable-key")
        with patch.object(backend, "auth_json_request"):
            self.assertEqual(self.client.get("/auth/me").get_json()["user"]["id"], "user-2")

    def test_password_login_json_wrong_password(self):
        with patch.object(backend, "auth_json_request", side_effect=backend.AuthError("x", 400, "invalid_credentials")):
            response = self.client.post("/auth/login", json={"email": "person@example.test", "password": "wrongpassword"})
        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.get_json()["error"], "Incorrect email or password.")
        self.assertFalse(self.client.get("/auth/me").get_json()["authenticated"])

    def test_password_login_unconfirmed_email(self):
        with patch.object(backend, "auth_json_request", side_effect=backend.AuthError("x", 400, "email_not_confirmed")):
            response = self.client.post("/auth/login", json={"email": "person@example.test", "password": "longpassword"})
        self.assertEqual(response.status_code, 403)
        self.assertIn("Confirm your email", response.get_json()["error"])

    def test_signup_validates_input_before_calling_supabase(self):
        with patch.object(backend, "auth_json_request") as call:
            bad_email = self.client.post("/auth/signup", json={"email": "not-an-email", "password": "longpassword"})
            short = self.client.post("/auth/signup", json={"email": "person@example.test", "password": "short"})
        self.assertEqual(bad_email.status_code, 400)
        self.assertEqual(short.status_code, 400)
        self.assertIn("at least 8", short.get_json()["error"])
        call.assert_not_called()

    def test_signup_with_email_confirmation_uses_pkce_and_does_not_sign_in(self):
        with patch.object(backend, "auth_json_request", return_value={"id": "user-3", "email": "new@example.test"}) as call:
            response = self.client.post("/auth/signup", json={"email": "new@example.test", "password": "longpassword", "name": "Somchai"})
        self.assertEqual(response.status_code, 202)
        path, payload, _ = call.call_args.args
        self.assertTrue(path.startswith("/auth/v1/signup?redirect_to="))
        redirect_to = urllib.parse.parse_qs(urllib.parse.urlparse(path).query)["redirect_to"][0]
        self.assertEqual(urllib.parse.parse_qs(urllib.parse.urlparse(redirect_to).query)["flow"], ["signup"])
        self.assertEqual(payload["code_challenge_method"], "s256")
        self.assertEqual(payload["data"], {"full_name": "Somchai"})
        self.assertFalse(self.client.get("/auth/me").get_json()["authenticated"])

    def test_signup_without_email_confirmation_signs_in(self):
        with patch.object(backend, "auth_json_request", return_value=self.SESSION):
            response = self.client.post("/auth/signup", json={"email": "person@example.test", "password": "longpassword"})
        self.assertEqual(response.status_code, 201)
        with patch.object(backend, "auth_json_request"):
            self.assertTrue(self.client.get("/auth/me").get_json()["authenticated"])

    def test_signup_confirmation_in_other_browser_asks_to_sign_in(self):
        with patch.object(backend, "auth_json_request") as call:
            response = self.client.get("/auth/callback?flow=signup&state=x&code=abc")
        self.assertIn("email+is+confirmed", response.location)
        call.assert_not_called()

    def test_forgot_password_does_not_reveal_unknown_email(self):
        with patch.object(backend, "auth_json_request", side_effect=backend.AuthError("x", 400, "user_not_found")):
            unknown = self.client.post("/auth/forgot", json={"email": "nobody@example.test"})
        with patch.object(backend, "auth_json_request", return_value={}):
            known = self.client.post("/auth/forgot", json={"email": "person@example.test"})
        self.assertEqual(unknown.status_code, known.status_code)
        self.assertEqual(unknown.get_json(), known.get_json())

    def test_recovery_link_leads_to_password_change(self):
        with patch.object(backend, "auth_json_request", return_value={}):
            self.client.post("/auth/forgot", json={"email": "person@example.test"})
        with self.client.session_transaction() as current:
            state = current["oauth_state"]
        with patch.object(backend, "auth_json_request", return_value=self.SESSION):
            callback = self.client.get(f"/auth/callback?flow=recovery&state={state}&code=recovery-code")
        self.assertTrue(callback.location.endswith("/reset-password"))
        self.assertEqual(self.client.get("/reset-password").status_code, 200)
        with patch.object(backend, "auth_json_request", return_value={"id": "user-2"}) as call:
            changed = self.client.post("/auth/reset-password", json={"password": "a-brand-new-password"})
        self.assertEqual(changed.status_code, 200)
        call.assert_called_once_with("/auth/v1/user", {"password": "a-brand-new-password"}, "test-publishable-key",
                                     "access-test", method="PUT")
        again = self.client.post("/auth/reset-password", json={"password": "another-password"})
        self.assertEqual(again.status_code, 401)

    def test_reset_password_requires_recovery_session(self):
        response = self.client.get("/reset-password")
        self.assertEqual(response.status_code, 302)
        self.assertIn("mode=forgot", response.location)

    def test_login_is_rate_limited(self):
        with patch.object(backend, "auth_json_request", side_effect=backend.AuthError("x", 400, "invalid_credentials")):
            codes = [self.client.post("/auth/login", json={"email": "person@example.test", "password": "wrongpassword"}).status_code
                     for _ in range(11)]
        self.assertEqual(codes[:10], [401] * 10)
        self.assertEqual(codes[10], 429)


if __name__ == "__main__":
    unittest.main()
