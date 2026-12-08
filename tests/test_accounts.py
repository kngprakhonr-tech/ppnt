import os
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

if "PPNT_DATABASE" not in os.environ:
    os.environ["PPNT_DATABASE"] = str(Path(tempfile.mkdtemp(prefix="ppnt-tests-")) / "test.sqlite3")

import app as backend

ADMIN = {"id": "admin-1", "email": "admin@example.test", "email_confirmed_at": "2026-12-01T00:00:00Z"}
PERSON = {"id": "person-1", "email": "person@example.test", "email_confirmed_at": "2026-12-01T00:00:00Z"}


def new_report():
    return {
        "id": f"EW-2026-{uuid.uuid4().hex[:8].upper()}", "confidence": "citizen_unverified", "status": "reported",
        "findings": "รายงานพื้นที่ชุมชน", "province": "ปราจีนบุรี", "district": "อ.เมือง",
        "subdistrict": "ต.ตัวอย่าง", "village": "หมู่ 1", "lat": 13.9, "lng": 101.6,
        "severity": "yellow", "lastUpdated": "2026-12-08", "confirmations": 1, "views": 1,
    }


class AccountTests(unittest.TestCase):
    def setUp(self):
        self.client = backend.app.test_client()
        env = patch.dict(os.environ, {"PPNT_ADMIN_EMAILS": "Admin@Example.test", "PPNT_ADMIN_TOKEN": "test-admin-token"})
        env.start()
        self.addCleanup(env.stop)

    def sign_in(self, user):
        token = {"access_token": "a", "refresh_token": "r", "expires_in": 3600, "user": user}
        with backend.app.test_request_context():
            session_id = backend.store_auth_session(token)
        with self.client.session_transaction() as current:
            current.clear()
            current["auth_session_id"] = session_id

    def test_admin_account_can_use_admin_routes_without_token(self):
        self.assertEqual(self.client.get("/api/admin/state").status_code, 401)
        self.sign_in(ADMIN)
        self.assertEqual(self.client.get("/api/admin/state").status_code, 200)
        me = self.client.get("/auth/me").get_json()
        self.assertTrue(me["isAdmin"])

    def test_non_admin_or_unconfirmed_account_is_not_admin(self):
        self.sign_in(PERSON)
        self.assertEqual(self.client.get("/api/admin/state").status_code, 401)
        self.assertFalse(self.client.get("/auth/me").get_json()["isAdmin"])
        self.sign_in(dict(ADMIN, email_confirmed_at=None))
        self.assertEqual(self.client.get("/api/admin/state").status_code, 401)

    def test_admin_account_write_from_other_site_is_refused(self):
        self.sign_in(ADMIN)
        state = self.client.get("/api/admin/state").get_json()
        refused = self.client.put("/api/admin/state", json=state, headers={"Origin": "https://evil.example"})
        self.assertEqual(refused.status_code, 401)
        allowed = self.client.put("/api/admin/state", json=state, headers={"Origin": "http://localhost"})
        self.assertEqual(allowed.status_code, 200)

    def test_signed_in_report_records_reporter_privately(self):
        self.sign_in(PERSON)
        report = new_report()
        pins = self.client.get("/api/state").get_json()["pins"]
        response = self.client.put("/api/state", json={"pins": pins + [report], "pendingQueue": []})
        self.assertEqual(response.status_code, 200)
        public = next(p for p in self.client.get("/api/state").get_json()["pins"] if p["id"] == report["id"])
        self.assertNotIn("reporterId", public)
        admin = self.client.get("/api/admin/state", headers={"X-Admin-Token": "test-admin-token"}).get_json()
        saved = next(p for p in admin["pins"] if p["id"] == report["id"])
        self.assertEqual(saved["reporterId"], "person-1")
        self.assertIn("person@example.test", admin["auditLog"][0]["actor"])
        # The public copy has no reporter fields; sending it back must still be accepted.
        again = self.client.put("/api/state", json={"pins": self.client.get("/api/state").get_json()["pins"], "pendingQueue": []})
        self.assertEqual(again.status_code, 200)

    def test_client_cannot_set_reporter_fields(self):
        report = dict(new_report(), reporterId="someone-else", reporterEmail="x@example.test")
        pins = self.client.get("/api/state").get_json()["pins"]
        self.assertEqual(self.client.put("/api/state", json={"pins": pins + [report], "pendingQueue": []}).status_code, 200)
        admin = self.client.get("/api/admin/state", headers={"X-Admin-Token": "test-admin-token"}).get_json()
        saved = next(p for p in admin["pins"] if p["id"] == report["id"])
        self.assertNotIn("reporterId", saved)
        self.assertNotIn("reporterEmail", saved)

    def test_confirmation_is_once_per_account_across_browsers(self):
        self.sign_in(PERSON)
        pin_id = "EW-2026-002"
        first = self.client.post(f"/api/pins/{pin_id}/confirm", json={"clientId": str(uuid.uuid4())})
        second = self.client.post(f"/api/pins/{pin_id}/confirm", json={"clientId": str(uuid.uuid4())})
        self.assertFalse(first.get_json()["alreadyVoted"])
        self.assertTrue(second.get_json()["alreadyVoted"])

    def test_login_requirement_blocks_anonymous_writes(self):
        with patch.dict(os.environ, {"PPNT_REQUIRE_LOGIN": "1"}):
            pins = self.client.get("/api/state").get_json()["pins"]
            report = self.client.put("/api/state", json={"pins": pins + [new_report()], "pendingQueue": []})
            confirm = self.client.post("/api/pins/EW-2026-003/confirm", json={"clientId": str(uuid.uuid4())})
            self.assertEqual(report.status_code, 401)
            self.assertEqual(confirm.status_code, 401)
            self.assertTrue(self.client.get("/api/health").get_json()["loginRequired"])
            self.sign_in(PERSON)
            ok = self.client.put("/api/state", json={"pins": pins + [new_report()], "pendingQueue": []})
            self.assertEqual(ok.status_code, 200)


if __name__ == "__main__":
    unittest.main()
