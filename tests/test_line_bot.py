import base64
import hashlib
import hmac
import json
import os
import tempfile
import time
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

if "PPNT_DATABASE" not in os.environ:
    os.environ["PPNT_DATABASE"] = str(Path(tempfile.mkdtemp(prefix="ppnt-tests-")) / "test.sqlite3")

import app as backend
import line_bot

SECRET = "test-line-secret"
JPEG = b"\xff\xd8\xff\xe0" + b"0" * 200
ADMIN = {"X-Admin-Token": "line-admin-token"}


class LineBotTests(unittest.TestCase):
    def setUp(self):
        self.client = backend.app.test_client()
        self.user = "U" + uuid.uuid4().hex
        self.replies = []
        env = patch.dict(os.environ, {"LINE_CHANNEL_SECRET": SECRET, "LINE_CHANNEL_ACCESS_TOKEN": "test-token",
                                      "PPNT_ADMIN_TOKEN": "line-admin-token", "PUBLIC_BASE_URL": "https://ppnt.example"})
        env.start()
        self.addCleanup(env.stop)
        post = patch.object(line_bot, "line_post", side_effect=lambda path, payload: self.replies.append((path, payload)))
        post.start()
        self.addCleanup(post.stop)
        content = patch.object(line_bot, "fetch_content", return_value=(JPEG, "image/jpeg"))
        self.fetch = content.start()
        self.addCleanup(content.stop)

    # helpers

    def send(self, *events, signature=None):
        body = json.dumps({"destination": "Ubot", "events": list(events)}).encode("utf-8")
        signature = signature or base64.b64encode(hmac.new(SECRET.encode(), body, hashlib.sha256).digest()).decode()
        return self.client.post("/line/webhook", data=body, headers={"X-Line-Signature": signature,
                                                                      "Content-Type": "application/json"})

    def event(self, kind="message", **extra):
        body = {"type": kind, "webhookEventId": uuid.uuid4().hex, "replyToken": uuid.uuid4().hex,
                "timestamp": int(time.time() * 1000), "source": {"type": "user", "userId": self.user}}
        body.update(extra)
        return body

    def say(self, words):
        return self.send(self.event(message={"type": "text", "id": uuid.uuid4().hex, "text": words}))

    def last_reply(self):
        path, payload = self.replies[-1]
        self.assertEqual(path, "/message/reply")
        return payload["messages"][-1]

    def run_flow_until_confirm(self, findings="พบกองสายไฟถูกเผาริมถนน"):
        self.say("แจ้งปัญหา")
        self.send(self.event(message={"type": "image", "id": "img1"}))
        self.say("พอแล้ว")
        self.send(self.event(message={"type": "location", "id": "loc1", "latitude": 13.95, "longitude": 101.58,
                                      "address": "หมู่ 5 ตำบลเขาไม้แก้ว อำเภอกบินทร์บุรี จังหวัดปราจีนบุรี 25110"}))
        self.say(findings)
        self.send(self.event("postback", postback={"data": "severity=red_suspected"}))

    # tests

    def test_rejects_bad_signature_and_missing_settings(self):
        self.assertEqual(self.send(self.event(), signature="bad").status_code, 401)
        with patch.dict(os.environ, {"LINE_CHANNEL_SECRET": ""}):
            self.assertEqual(self.send(self.event()).status_code, 503)

    def test_full_report_flow_creates_pin(self):
        self.run_flow_until_confirm()
        summary = self.last_reply()["text"]
        self.assertIn("ต.เขาไม้แก้ว อ.กบินทร์บุรี ปราจีนบุรี", summary)
        self.assertIn("แดง (สงสัย)", summary)
        self.send(self.event("postback", postback={"data": "confirm=yes"}))
        done = self.last_reply()["text"]
        self.assertIn("รับเรื่องแล้ว", done)
        self.assertIn("https://ppnt.example/", done)
        pin_id = done.split("เลขที่ ")[1].split()[0]
        public = self.client.get(f"/api/pins/{pin_id}").get_json()
        self.assertEqual((public["lat"], public["lng"], public["province"]), (13.95, 101.58, "ปราจีนบุรี"))
        self.assertTrue(public["photoWide"].startswith("data:image/jpeg;base64,"))
        self.assertNotIn("reporterId", public)
        admin = next(p for p in self.client.get("/api/admin/state", headers=ADMIN).get_json()["pins"] if p["id"] == pin_id)
        self.assertEqual(admin["reporterId"], "line:" + self.user)
        self.say("รายงานของฉัน")
        self.assertIn(pin_id, self.last_reply()["text"])

    def test_two_photos_move_straight_to_location(self):
        self.say("แจ้งปัญหา")
        self.send(self.event(message={"type": "image", "id": "a"}))
        self.send(self.event(message={"type": "image", "id": "b"}))
        self.assertIn("แชร์ตำแหน่ง", self.last_reply()["text"])

    def test_report_naming_business_waits_for_review(self):
        self.run_flow_until_confirm("กองขยะหลัง บริษัท ตัวอย่าง จำกัด")
        self.send(self.event("postback", postback={"data": "confirm=yes"}))
        self.assertIn("ผู้ดูแลจะตรวจ", self.last_reply()["text"])
        pending = self.client.get("/api/admin/pending", headers=ADMIN).get_json()["pending"]
        self.assertIn("line:" + self.user, [p.get("reporterId") for p in pending])

    def test_cancel_and_wrong_input_reprompts(self):
        self.say("แจ้งปัญหา")
        self.say("สวัสดี")
        self.assertIn("ส่งรูป", self.last_reply()["text"])
        self.fetch.return_value = (b"\x89PNG....", "image/png")
        self.send(self.event(message={"type": "image", "id": "png"}))
        self.assertIn("JPEG", self.replies[-1][1]["messages"][0]["text"])
        self.say("ยกเลิก")
        self.assertIn("ยกเลิกแล้ว", self.last_reply()["text"])
        self.say("พอแล้ว")
        self.assertIn("แจ้งปัญหา", self.last_reply()["text"])  # back to the help text

    def test_redelivered_event_is_handled_once(self):
        event = self.event(message={"type": "text", "id": "x", "text": "แจ้งปัญหา"})
        self.send(event)
        self.send(event)
        self.assertEqual(len(self.replies), 1)

    def test_group_messages_are_ignored(self):
        self.send(self.event(message={"type": "text", "id": "g", "text": "แจ้งปัญหา"},
                             source={"type": "group", "groupId": "G1", "userId": self.user}))
        self.assertEqual(self.replies, [])

    def test_follow_sends_help(self):
        self.send(self.event("follow"))
        self.assertIn("แจ้งปัญหา", self.last_reply()["text"])

    def test_reports_per_hour_are_limited(self):
        for _ in range(line_bot.MAX_REPORTS_PER_HOUR):
            self.run_flow_until_confirm()
            self.send(self.event("postback", postback={"data": "confirm=yes"}))
            self.assertIn("รับเรื่องแล้ว", self.last_reply()["text"])
        self.run_flow_until_confirm()
        self.send(self.event("postback", postback={"data": "confirm=yes"}))
        self.assertIn("รอสักชั่วโมง", self.last_reply()["text"])

    def test_status_change_notification_is_opt_in(self):
        self.run_flow_until_confirm()
        self.send(self.event("postback", postback={"data": "confirm=yes"}))
        pin_id = self.last_reply()["text"].split("เลขที่ ")[1].split()[0]
        self.replies.clear()
        self.client.patch(f"/api/pins/{pin_id}", json={"status": "acknowledged"}, headers=ADMIN)
        self.assertEqual(self.replies, [])
        with patch.dict(os.environ, {"LINE_NOTIFY_STATUS": "1"}):
            self.client.patch(f"/api/pins/{pin_id}", json={"status": "inspected"}, headers=ADMIN)
        self.assertEqual(self.replies[-1][0], "/message/push")
        self.assertEqual(self.replies[-1][1]["to"], self.user)


class AddressTests(unittest.TestCase):
    def test_parse_thai_addresses(self):
        self.assertEqual(line_bot.parse_thai_address("ต.ในเมือง อ.เมืองน่าน จ.น่าน")["district"], "อ.เมืองน่าน")
        bangkok = line_bot.parse_thai_address("แขวงลุมพินี เขตปทุมวัน กรุงเทพมหานคร 10330")
        self.assertEqual((bangkok["province"], bangkok["district"], bangkok["subdistrict"]), ("กรุงเทพมหานคร", "ปทุมวัน", "ลุมพินี"))
        self.assertEqual(line_bot.parse_thai_address("")["province"], "")


if __name__ == "__main__":
    unittest.main()
