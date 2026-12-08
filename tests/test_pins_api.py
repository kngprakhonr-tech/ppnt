import json
import os
import sqlite3
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

if "PPNT_DATABASE" not in os.environ:
    os.environ["PPNT_DATABASE"] = str(Path(tempfile.mkdtemp(prefix="ppnt-tests-")) / "test.sqlite3")

import app as backend

ADMIN = {"X-Admin-Token": "pins-admin-token"}
PERSON = {"id": "pins-person", "email": "reporter@example.test", "email_confirmed_at": "2026-12-01T00:00:00Z",
          "user_metadata": {"full_name": "Somsri"}, "app_metadata": {"provider": "email"}}


def report(**extra):
    body = {"findings": "พบกองสายไฟถูกเผา", "province": "ระยอง", "district": "อ.ปลวกแดง",
            "subdistrict": "ต.มาบยางพร", "village": "หมู่ 3", "lat": 12.97, "lng": 101.1, "severity": "red"}
    body.update(extra)
    return body


class PinsApiTests(unittest.TestCase):
    def setUp(self):
        self.client = backend.app.test_client()
        backend.RATE_HITS.clear()
        env = patch.dict(os.environ, {"PPNT_ADMIN_TOKEN": "pins-admin-token", "PPNT_REQUIRE_LOGIN": ""})
        env.start()
        self.addCleanup(env.stop)

    def sign_in(self, user):
        token = {"access_token": "a", "refresh_token": "r", "expires_in": 3600, "user": user}
        with backend.app.test_request_context():
            session_id = backend.store_auth_session(token)
        with self.client.session_transaction() as current:
            current.clear()
            current["auth_session_id"] = session_id

    def test_list_filters_and_paginates(self):
        everything = self.client.get("/api/pins?limit=500").get_json()
        self.assertGreaterEqual(everything["total"], 36)
        self.assertTrue(all("adminCompanyRef" not in pin for pin in everything["pins"]))
        province = everything["pins"][0]["province"]
        filtered = self.client.get("/api/pins", query_string={"province": province}).get_json()
        self.assertTrue(filtered["pins"])
        self.assertTrue(all(pin["province"] == province for pin in filtered["pins"]))
        page = self.client.get("/api/pins?limit=5&offset=5").get_json()
        self.assertEqual([p["id"] for p in page["pins"]], [p["id"] for p in everything["pins"][5:10]])
        self.assertEqual(self.client.get("/api/pins/EW-2026-001").get_json()["id"], "EW-2026-001")
        self.assertEqual(self.client.get("/api/pins/EW-0000-NOPE").status_code, 404)

    def test_create_report_goes_live_with_server_controlled_fields(self):
        response = self.client.post("/api/pins", json=report(confirmations=999, views=999, reporterId="forged"))
        self.assertEqual(response.status_code, 201)
        pin = response.get_json()
        self.assertRegex(pin["id"], r"^EW-\d{4}-[0-9A-F]{8}$")
        self.assertEqual((pin["confirmations"], pin["views"], pin["status"]), (1, 0, "reported"))
        self.assertNotIn("reporterId", pin)
        self.assertEqual(self.client.get("/api/pins?limit=1").get_json()["pins"][0]["id"], pin["id"])
        self.assertEqual(self.client.post("/api/pins", json=report(id=pin["id"])).status_code, 409)

    def test_create_report_validates(self):
        self.assertEqual(self.client.post("/api/pins", json=report(lat=200)).status_code, 400)
        self.assertEqual(self.client.post("/api/pins", json=report(status="cleaned")).status_code, 400)
        self.assertEqual(self.client.post("/api/pins", json=report(photoWide="data:image/png;base64,AAAA")).status_code, 400)
        self.assertEqual(self.client.post("/api/pins", data="nope").status_code, 400)

    def test_report_naming_a_business_waits_for_admin(self):
        response = self.client.post("/api/pins", json=report(findings="กองขยะของ บริษัท ตัวอย่าง จำกัด"))
        self.assertEqual(response.status_code, 202)
        pin_id = response.get_json()["id"]
        self.assertEqual(self.client.get(f"/api/pins/{pin_id}").status_code, 404)
        self.assertEqual(self.client.get("/api/admin/pending").status_code, 401)
        pending = self.client.get("/api/admin/pending", headers=ADMIN).get_json()["pending"]
        self.assertIn(pin_id, [p["id"] for p in pending])
        self.assertEqual(self.client.post(f"/api/admin/pending/{pin_id}/approve", headers=ADMIN).status_code, 200)
        self.assertEqual(self.client.get(f"/api/pins/{pin_id}").status_code, 200)

    def test_admin_can_reject_pending_report(self):
        pin_id = self.client.post("/api/pins", json=report(findings="หจก. ตัวอย่าง ทิ้งขยะ")).get_json()["id"]
        self.assertEqual(self.client.delete(f"/api/admin/pending/{pin_id}").status_code, 401)
        self.assertEqual(self.client.delete(f"/api/admin/pending/{pin_id}", headers=ADMIN).status_code, 200)
        pending = self.client.get("/api/admin/pending", headers=ADMIN).get_json()["pending"]
        self.assertNotIn(pin_id, [p["id"] for p in pending])
        audit = self.client.get("/api/admin/audit?limit=1", headers=ADMIN).get_json()
        self.assertEqual(audit["entries"][0]["action"], "ปฏิเสธรายงาน")

    def test_public_patch_is_limited(self):
        pin_id = self.client.post("/api/pins", json=report()).get_json()["id"]
        self.assertEqual(self.client.patch(f"/api/pins/{pin_id}", json={"severity": "green"}).status_code, 403)
        self.assertEqual(self.client.patch(f"/api/pins/{pin_id}", json={"status": "cleaned"}).status_code, 403)
        forwarded = self.client.patch(f"/api/pins/{pin_id}", json={"status": "forwarded"})
        self.assertEqual(forwarded.status_code, 200)
        self.assertEqual(forwarded.get_json()["status"], "forwarded")
        self.assertEqual(self.client.patch(f"/api/pins/{pin_id}", json={"status": "reported"}).status_code, 403)

    def test_admin_patch_and_delete(self):
        pin_id = self.client.post("/api/pins", json=report()).get_json()["id"]
        changed = self.client.patch(f"/api/pins/{pin_id}", json={"severity": "green", "status": "cleaned"}, headers=ADMIN)
        self.assertEqual(changed.status_code, 200)
        self.assertEqual(self.client.get(f"/api/pins/{pin_id}").get_json()["severity"], "green")
        self.assertEqual(self.client.patch(f"/api/pins/{pin_id}", json={"id": "EW-2026-FFFFFFFF"}, headers=ADMIN).status_code, 400)
        self.assertEqual(self.client.delete(f"/api/pins/{pin_id}").status_code, 401)
        self.assertEqual(self.client.delete(f"/api/pins/{pin_id}", headers=ADMIN).status_code, 200)
        self.assertEqual(self.client.get(f"/api/pins/{pin_id}").status_code, 404)

    def test_view_counter(self):
        before = self.client.get("/api/pins/EW-2026-004").get_json().get("views", 0)
        self.assertEqual(self.client.post("/api/pins/EW-2026-004/view").get_json()["views"], before + 1)

    def test_reports_are_rate_limited(self):
        codes = [self.client.post("/api/pins", json=report()).status_code for _ in range(11)]
        self.assertEqual(codes[:10], [201] * 10)
        self.assertEqual(codes[10], 429)

    def test_profile_and_my_reports(self):
        self.assertEqual(self.client.get("/api/me").status_code, 401)
        self.sign_in(PERSON)
        me = self.client.get("/api/me").get_json()
        self.assertEqual((me["email"], me["displayName"], me["provider"]), ("reporter@example.test", "Somsri", "email"))
        live = self.client.post("/api/pins", json=report()).get_json()["id"]
        held = self.client.post("/api/pins", json=report(findings="บริษัท ตัวอย่าง")).get_json()["id"]
        mine = self.client.get("/api/me/reports").get_json()["reports"]
        self.assertEqual({(p["id"], p["pending"]) for p in mine}, {(live, False), (held, True)})
        self.assertEqual(self.client.get("/api/me").get_json()["reportCount"], 2)
        renamed = self.client.patch("/api/me", json={"displayName": "  Somsri K.  "})
        self.assertEqual(renamed.get_json()["displayName"], "Somsri K.")
        self.assertEqual(self.client.patch("/api/me", json={"email": "x@example.test"}).status_code, 400)
        # Signing in again keeps the name the person chose.
        self.sign_in(PERSON)
        self.assertEqual(self.client.get("/api/me").get_json()["displayName"], "Somsri K.")


class MigrationTests(unittest.TestCase):
    def test_single_document_database_moves_into_tables(self):
        path = Path(tempfile.mkdtemp(prefix="ppnt-migrate-")) / "old.sqlite3"
        legacy = {"pins": [{"id": "EW-2026-AAAAAAAA", "province": "น่าน"}, {"id": "EW-2026-BBBBBBBB", "province": "ตาก"}],
                  "pendingQueue": [{"id": "EW-2026-CCCCCCCC"}],
                  "auditLog": [{"actor": "b", "action": "new", "pinId": "", "detail": "", "time": ""},
                               {"actor": "a", "action": "old", "pinId": "", "detail": "", "time": ""}]}
        with sqlite3.connect(path) as db:
            db.execute("CREATE TABLE app_state (id INTEGER PRIMARY KEY CHECK(id=1), document TEXT NOT NULL)")
            db.execute("INSERT INTO app_state VALUES(1, ?)", (json.dumps(legacy),))
        with patch.object(backend, "DB_PATH", path):
            backend.initialize()
            backend.initialize()  # running again must not duplicate anything
            state = backend.read_state()
        self.assertEqual([p["id"] for p in state["pins"]], ["EW-2026-AAAAAAAA", "EW-2026-BBBBBBBB"])
        self.assertEqual([p["id"] for p in state["pendingQueue"]], ["EW-2026-CCCCCCCC"])
        self.assertEqual([e["action"] for e in state["auditLog"]], ["new", "old"])


if __name__ == "__main__":
    unittest.main()
