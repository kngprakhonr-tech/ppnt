import json
import os
import tempfile
import unittest
import uuid
from pathlib import Path

TEST_ROOT = Path(tempfile.mkdtemp(prefix="ppnt-tests-"))
os.environ["PPNT_DATABASE"] = str(TEST_ROOT / "test.sqlite3")
os.environ["PPNT_ADMIN_TOKEN"] = "test-admin-token"

import app as backend


class ApiTests(unittest.TestCase):
    def setUp(self):
        self.client = backend.app.test_client()

    def test_public_state_hides_internal_reference_and_seed_file(self):
        response = self.client.get("/api/state")
        self.assertEqual(response.status_code, 200)
        pins = response.get_json()["pins"]
        self.assertEqual(len(pins), 36)
        self.assertTrue(all("adminCompanyRef" not in pin for pin in pins))
        self.assertEqual(self.client.get("/data/seed_pins.json").status_code, 404)
        seed_module = self.client.get("/data/seedData.js").get_data(as_text=True)
        self.assertNotIn("adminCompanyRef:", seed_module)

    def test_confirmation_is_once_per_browser_and_pin(self):
        client_id = str(uuid.uuid4())
        first = self.client.post("/api/pins/EW-2026-001/confirm", json={"clientId": client_id})
        second = self.client.post("/api/pins/EW-2026-001/confirm", json={"clientId": client_id})
        self.assertEqual(first.status_code, 200)
        self.assertFalse(first.get_json()["alreadyVoted"])
        self.assertTrue(second.get_json()["alreadyVoted"])
        self.assertEqual(second.get_json()["pin"]["confirmations"], first.get_json()["pin"]["confirmations"])

    def test_public_submission_is_shared_and_moderated(self):
        existing = self.client.get("/api/state").get_json()["pins"]
        report_id = f"EW-2026-{uuid.uuid4().hex[:8].upper()}"
        report = {
            "id": report_id, "confidence": "citizen_unverified", "status": "reported",
            "findings": "ตัวอย่างรายงาน", "province": "ปราจีนบุรี", "district": "อ.เมือง",
            "subdistrict": "ต.ตัวอย่าง", "village": "หมู่ 1", "lat": 13.9, "lng": 101.6,
            "severity": "yellow", "lastUpdated": "2026-12-07", "confirmations": 1,
            "views": 1, "nearbyFeatures": [], "hasBurning": False,
            "hasFreeSoil": False, "hasWireScraps": False,
        }
        response = self.client.put("/api/state", json={"pins": existing + [report], "pendingQueue": []})
        self.assertEqual(response.status_code, 200)
        ids = [pin["id"] for pin in self.client.get("/api/state").get_json()["pins"]]
        self.assertIn(report_id, ids)

        pending = dict(report, id=f"EW-2026-{uuid.uuid4().hex[:8].upper()}")
        pending["findings"] = "พบกองขยะที่ระบุ บริษัท ตัวอย่าง"
        result = self.client.put("/api/state", json={"pins": response.get_json()["pins"] + [pending], "pendingQueue": []})
        self.assertEqual(result.status_code, 200)
        admin = self.client.get("/api/admin/state", headers={"X-Admin-Token": "test-admin-token"}).get_json()
        self.assertIn(pending["id"], [item["id"] for item in admin["pendingQueue"]])

        public_pins = self.client.get("/api/state").get_json()["pins"]
        next_report = dict(report, id=f"EW-2026-{uuid.uuid4().hex[:8].upper()}")
        next_report["findings"] = "รายงานพื้นที่ชุมชน"
        next_result = self.client.put("/api/state", json={"pins": public_pins + [next_report], "pendingQueue": []})
        self.assertEqual(next_result.status_code, 200)
        admin = self.client.get("/api/admin/state", headers={"X-Admin-Token": "test-admin-token"}).get_json()
        self.assertIn(pending["id"], [item["id"] for item in admin["pendingQueue"]])

    def test_public_client_cannot_change_moderation_fields(self):
        document = self.client.get("/api/state").get_json()
        document["pins"][0]["severity"] = "green"
        response = self.client.put("/api/state", json=document)
        self.assertEqual(response.status_code, 403)

    def test_admin_routes_require_token_and_reset_votes(self):
        self.assertEqual(self.client.get("/api/admin/state").status_code, 401)
        headers = {"X-Admin-Token": "test-admin-token"}
        self.assertEqual(self.client.get("/api/admin/state", headers=headers).status_code, 200)
        client_id = str(uuid.uuid4())
        self.client.post("/api/pins/EW-2026-001/confirm", json={"clientId": client_id})
        self.assertEqual(self.client.post("/api/admin/reset", headers=headers).status_code, 200)
        repeated = self.client.post("/api/pins/EW-2026-001/confirm", json={"clientId": client_id})
        self.assertFalse(repeated.get_json()["alreadyVoted"])

    def test_private_project_files_are_not_served(self):
        for path in ("/.env", "/.env.example", "/.git/config", "/app.py", "/README.md", "/requirements.txt",
                     "/tests/test_api.py", "/data/private_seed_refs.json", "/data/ppnt.sqlite3",
                     "/data/ppnt.sqlite3-wal", "/data/seed_pins.json", "/templates/login.html",
                     "/js/../app.py", "/assets/.hidden.png"):
            self.assertEqual(self.client.get(path).status_code, 404, path)
        for path in ("/", "/styles.css", "/js/app.js", "/assets/logo.jpg", "/data/seedData.js"):
            self.assertEqual(self.client.get(path).status_code, 200, path)

    def test_security_headers(self):
        response = self.client.get("/api/health")
        self.assertEqual(response.headers["X-Content-Type-Options"], "nosniff")
        self.assertEqual(response.headers["X-Frame-Options"], "DENY")
        self.assertEqual(response.headers["Cache-Control"], "no-store")


if __name__ == "__main__":
    unittest.main()
