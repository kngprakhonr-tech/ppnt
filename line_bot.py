"""LINE Messaging API bot: people report a problem in LINE, one question at a time.

Conversation: "แจ้งปัญหา" -> photo(s) -> location -> description -> severity -> confirm -> saved report.
The bot needs LINE_CHANNEL_SECRET (to check webhook signatures) and LINE_CHANNEL_ACCESS_TOKEN
(to reply and to download photos). Without them the webhook answers 503.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request

from flask import Blueprint, jsonify, request

LINE_API = "https://api.line.me/v2/bot"
LINE_DATA_API = "https://api-data.line.me/v2/bot"
CONVERSATION_TTL_SECONDS = 30 * 60
MAX_PHOTOS = 2
MAX_PHOTO_BYTES = 4_400_000  # The stored data URL must stay under the 6,000,000-character limit.
MAX_REPORTS_PER_HOUR = 5
MAX_FINDINGS = 1000

START_WORDS = {"แจ้งปัญหา", "แจ้ง", "report", "เริ่ม", "start"}
CANCEL_WORDS = {"ยกเลิก", "cancel"}
MY_REPORTS_WORDS = {"รายงานของฉัน", "เรื่องของฉัน", "my reports"}
HELP_WORDS = {"ช่วยเหลือ", "help", "วิธีใช้"}
SKIP_PHOTO_WORDS = {"พอแล้ว", "ไม่มีรูปเพิ่ม", "ข้าม", "ถัดไป"}

SEVERITIES = {
    "red_suspected": "แดง (สงสัย)",
    "yellow": "เหลือง",
    "water_watch": "เฝ้าระวังน้ำ",
    "other_industrial": "กากอุตสาหกรรมอื่น",
}
STATUS_LABELS = {
    "reported": "แจ้งแล้ว",
    "forwarded": "ส่งต่อแล้ว",
    "acknowledged": "หน่วยงานรับเรื่อง",
    "inspected": "ตรวจแล้ว",
    "cleaned": "เก็บกวาดแล้ว",
}

HELP_TEXT = (
    "สวัสดีครับ บอทนี้ใช้แจ้งปัญหาในพื้นที่ให้ขึ้นแผนที่ ฟังหน่อย\n\n"
    "• พิมพ์ \"แจ้งปัญหา\" เพื่อเริ่มแจ้ง (ส่งรูป → ตำแหน่ง → รายละเอียด)\n"
    "• พิมพ์ \"รายงานของฉัน\" เพื่อดูเรื่องที่เคยแจ้ง\n"
    "• พิมพ์ \"ยกเลิก\" เพื่อหยุดกลางทาง"
)


# ---------------------------------------------------------------- LINE API calls (patched in tests)

def _settings():
    return os.environ.get("LINE_CHANNEL_SECRET", ""), os.environ.get("LINE_CHANNEL_ACCESS_TOKEN", "")


def line_post(path, payload):
    _, token = _settings()
    req = urllib.request.Request(
        LINE_API + path, data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=10) as response:
        response.read()


def fetch_content(message_id):
    """Download a photo the person sent. Returns (bytes, content type)."""
    _, token = _settings()
    req = urllib.request.Request(f"{LINE_DATA_API}/message/{urllib.parse.quote(message_id)}/content",
                                 headers={"Authorization": f"Bearer {token}"})
    with urllib.request.urlopen(req, timeout=20) as response:
        data = response.read(MAX_PHOTO_BYTES + 1)
        return data, response.headers.get("Content-Type", "")


def signature_ok(body: bytes, signature: str) -> bool:
    secret, _ = _settings()
    expected = base64.b64encode(hmac.new(secret.encode("utf-8"), body, hashlib.sha256).digest()).decode("ascii")
    return bool(signature) and hmac.compare_digest(expected, signature)


# ---------------------------------------------------------------- message builders

def text(message, quick=None):
    body = {"type": "text", "text": message[:5000]}
    if quick:
        body["quickReply"] = {"items": [{"type": "action", "action": action} for action in quick[:13]]}
    return body


def say(label, words=None):
    return {"type": "message", "label": label[:20], "text": words or label}


def postback(label, data, display=None):
    return {"type": "postback", "label": label[:20], "data": data, "displayText": display or label}


CANCEL = say("ยกเลิก")


# ---------------------------------------------------------------- Thai address parsing

_ADDRESS_PARTS = {
    "province": (r"(?:จังหวัด|จ\.)\s*([^\s,]+)", r"(กรุงเทพมหานคร|กรุงเทพฯ?)"),
    "district": (r"(?:อำเภอ|อ\.|เขต)\s*([^\s,]+)",),
    "subdistrict": (r"(?:ตำบล|ต\.|แขวง)\s*([^\s,]+)",),
}


def parse_thai_address(address):
    """Best-effort split of a LINE location address into province, district and subdistrict."""
    address = address or ""
    found = {}
    for field, patterns in _ADDRESS_PARTS.items():
        for pattern in patterns:
            match = re.search(pattern, address)
            if match:
                found[field] = match.group(1).strip()
                break
    province = found.get("province", "")
    if province.startswith("กรุงเทพ"):
        province = "กรุงเทพมหานคร"
    district = found.get("district", "")
    subdistrict = found.get("subdistrict", "")
    return {
        "province": province[:200],
        "district": (("อ." + district) if district and province != "กรุงเทพมหานคร" else district)[:200],
        "subdistrict": (("ต." + subdistrict) if subdistrict and province != "กรุงเทพมหานคร" else subdistrict)[:200],
        "village": address[:200],
    }


# ---------------------------------------------------------------- blueprint

def create_blueprint(core):
    """Build the /line routes. `core` is the app module, so the bot shares its storage and rules."""
    bp = Blueprint("line_bot", __name__)

    def ensure_tables(db):
        db.execute("CREATE TABLE IF NOT EXISTS line_conversations (user_id TEXT PRIMARY KEY, step TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL)")
        db.execute("CREATE TABLE IF NOT EXISTS line_events (event_id TEXT PRIMARY KEY, received_at INTEGER NOT NULL)")

    with core.write_tx() as db:
        ensure_tables(db)

    # -- conversation state

    def load(db, user_id):
        row = db.execute("SELECT step, data, updated_at FROM line_conversations WHERE user_id=?", (user_id,)).fetchone()
        if not row or row["updated_at"] < time.time() - CONVERSATION_TTL_SECONDS:
            return None, {}
        return row["step"], json.loads(row["data"])

    def save(db, user_id, step, data):
        db.execute("INSERT INTO line_conversations(user_id, step, data, updated_at) VALUES(?, ?, ?, ?) "
                   "ON CONFLICT(user_id) DO UPDATE SET step=excluded.step, data=excluded.data, updated_at=excluded.updated_at",
                   (user_id, step, json.dumps(data, ensure_ascii=False), int(time.time())))

    def clear(db, user_id):
        db.execute("DELETE FROM line_conversations WHERE user_id=?", (user_id,))

    def already_handled(db, event):
        event_id = event.get("webhookEventId")
        if not event_id:
            return False
        try:
            db.execute("INSERT INTO line_events(event_id, received_at) VALUES(?, ?)", (event_id, int(time.time())))
            return False
        except core.sqlite3.IntegrityError:
            return True

    # -- prompts

    def ask_photo(count=0):
        if count == 0:
            return text("ส่งรูปของปัญหามาได้เลยครับ (สูงสุด 2 รูป)",
                        [{"type": "camera", "label": "ถ่ายรูป"}, {"type": "cameraRoll", "label": "เลือกรูป"}, CANCEL])
        return text("ได้รับรูปแล้ว ส่งอีก 1 รูปได้ หรือกด \"พอแล้ว\" เพื่อไปต่อ",
                    [{"type": "cameraRoll", "label": "เลือกรูป"}, say("พอแล้ว"), CANCEL])

    def ask_location():
        return text("แชร์ตำแหน่งของปัญหาครับ (กดปุ่ม \"ส่งตำแหน่ง\" แล้วเลื่อนหมุดให้ตรงจุด)",
                    [{"type": "location", "label": "ส่งตำแหน่ง"}, CANCEL])

    def ask_findings():
        return text("อธิบายปัญหาสั้น ๆ ครับ เช่น เห็นอะไร มีการเผาไหม กองใหญ่แค่ไหน ตั้งแต่เมื่อไร", [CANCEL])

    def ask_severity():
        return text("ประเมินระดับปัญหาครับ",
                    [postback(label, f"severity={key}") for key, label in SEVERITIES.items()] + [CANCEL])

    def summary(data):
        place = " ".join(part for part in (data.get("subdistrict"), data.get("district"), data.get("province")) if part)
        return text(
            "ตรวจสอบข้อมูลก่อนส่งครับ\n\n"
            f"รูป: {len(data.get('photos', []))} รูป\n"
            f"ตำแหน่ง: {place or data.get('village') or '-'} ({data['lat']:.5f}, {data['lng']:.5f})\n"
            f"ระดับ: {SEVERITIES.get(data.get('severity'), '-')}\n"
            f"รายละเอียด: {data.get('findings', '')}",
            [postback("ยืนยันส่ง", "confirm=yes", "ยืนยันส่ง"), postback("เริ่มใหม่", "confirm=restart", "เริ่มใหม่"), CANCEL])

    # -- actions

    def recent_report_count(db, reporter):
        since = core.datetime.fromtimestamp(time.time() - 3600, core.timezone.utc).isoformat(timespec="seconds")
        return sum(db.execute(f"SELECT COUNT(*) FROM {table} WHERE json_extract(data, '$.reporterId')=? AND created_at>=?",
                              (reporter, since)).fetchone()[0] for table in core.PIN_TABLES)

    def submit(db, user_id, data):
        reporter = "line:" + user_id
        if recent_report_count(db, reporter) >= MAX_REPORTS_PER_HOUR:
            return text("ชั่วโมงนี้แจ้งเข้ามาหลายเรื่องแล้ว กรุณารอสักชั่วโมงแล้วลองใหม่ครับ")
        photos = data.get("photos", [])
        pin = {
            "id": f"EW-{core.datetime.now(core.BANGKOK).year}-{core.secrets.token_hex(4).upper()}",
            "confidence": "citizen_unverified",
            "status": "reported",
            "severity": data.get("severity", "yellow"),
            "findings": data.get("findings", ""),
            "lat": data["lat"],
            "lng": data["lng"],
            "province": data.get("province", ""),
            "district": data.get("district", ""),
            "subdistrict": data.get("subdistrict", ""),
            "village": data.get("village", ""),
            "photoWide": photos[0] if photos else None,
            "photoClose": photos[1] if len(photos) > 1 else None,
            "confirmations": 1,
            "views": 0,
            "lastUpdated": core.now_date(),
            "dateLabel": core.now_date(),
            "sourceLabel": "LINE",
            "source": "line",
            "reporterId": reporter,
        }
        problem = core.new_report_problem(pin)
        if problem:
            core.app.logger.warning("LINE report rejected: %s", problem)
            return text("บันทึกไม่สำเร็จ ข้อมูลบางส่วนไม่ถูกต้อง กรุณาพิมพ์ \"แจ้งปัญหา\" แล้วลองใหม่ครับ")
        held = core.mentions_business(pin)
        if held:
            pin["adminCompanyRef"] = "ตรวจพบคำระบุธุรกิจ รอผู้ดูแลกลั่นกรอง"
            core.insert_pin(db, pin, "pending_pins", front=False)
        else:
            core.insert_pin(db, pin)
        core.add_audit(db, core.audit("ประชาชน (LINE)", "ส่งรายงานใหม่", pin["id"], pin["province"]))
        clear(db, user_id)
        base = os.environ.get("PUBLIC_BASE_URL", "").rstrip("/")
        link = f"\nดูบนแผนที่: {base}/" if base else ""
        if held:
            return text(f"รับเรื่องแล้วครับ เลขที่ {pin['id']}\nข้อความมีชื่อธุรกิจ ผู้ดูแลจะตรวจก่อนขึ้นแผนที่{link}",
                        [say("รายงานของฉัน"), say("แจ้งปัญหา")])
        return text(f"รับเรื่องแล้วครับ เลขที่ {pin['id']}\nขึ้นแผนที่เรียบร้อย ขอบคุณที่ช่วยแจ้ง{link}",
                    [say("รายงานของฉัน"), say("แจ้งปัญหา")])

    def my_reports(db, user_id):
        reporter = "line:" + user_id
        rows = []
        for table, pending in (("pending_pins", True), ("pins", False)):
            for row in db.execute(f"SELECT data, created_at FROM {table} WHERE json_extract(data, '$.reporterId')=? "
                                  "ORDER BY created_at DESC LIMIT 5", (reporter,)):
                rows.append((row["created_at"], json.loads(row["data"]), pending))
        rows.sort(key=lambda item: item[0], reverse=True)
        if not rows:
            return text("ยังไม่มีเรื่องที่แจ้งผ่าน LINE ครับ", [say("แจ้งปัญหา")])
        lines = [f"• {pin['id']} — {'รอผู้ดูแลตรวจ' if pending else STATUS_LABELS.get(pin.get('status'), pin.get('status'))}"
                 f" ({pin.get('province') or pin.get('village', '')[:30]})" for _, pin, pending in rows[:5]]
        return text("เรื่องที่แจ้งล่าสุด\n" + "\n".join(lines), [say("แจ้งปัญหา")])

    def store_photo(message_id):
        data, content_type = fetch_content(message_id)
        if len(data) > MAX_PHOTO_BYTES:
            return None, "รูปใหญ่เกินไป กรุณาส่งรูปที่เล็กกว่านี้ครับ"
        if not content_type.startswith("image/jpeg") and not data.startswith(b"\xff\xd8"):
            return None, "รองรับเฉพาะรูป JPEG ครับ ลองถ่ายหรือเลือกรูปใหม่"
        return "data:image/jpeg;base64," + base64.b64encode(data).decode("ascii"), None

    # -- one event

    def handle(db, event):
        source = event.get("source") or {}
        user_id = source.get("userId")
        kind = event.get("type")
        if not user_id or source.get("type") not in (None, "user"):
            return None  # Reports are taken in one-to-one chats only.
        if kind == "follow":
            return [text(HELP_TEXT, [say("แจ้งปัญหา"), say("รายงานของฉัน")])]
        if kind == "unfollow":
            clear(db, user_id)
            return None
        step, data = load(db, user_id)
        message = event.get("message") or {}
        words = message.get("text", "").strip() if message.get("type") == "text" else ""
        lowered = words.lower()
        action = (event.get("postback") or {}).get("data", "") if kind == "postback" else ""

        if lowered in CANCEL_WORDS:
            clear(db, user_id)
            return [text("ยกเลิกแล้วครับ พิมพ์ \"แจ้งปัญหา\" เมื่อต้องการเริ่มใหม่", [say("แจ้งปัญหา")])]
        if lowered in START_WORDS or action == "confirm=restart":
            save(db, user_id, "photo", {"photos": []})
            return [ask_photo()]
        if lowered in MY_REPORTS_WORDS:
            return [my_reports(db, user_id)]
        if lowered in HELP_WORDS or step is None:
            if kind == "message" or kind == "postback":
                return [text(HELP_TEXT, [say("แจ้งปัญหา"), say("รายงานของฉัน")])]
            return None

        if step == "photo":
            if message.get("type") == "image":
                photo, problem = store_photo(message["id"])
                if problem:
                    return [text(problem), ask_photo(len(data["photos"]))]
                data["photos"].append(photo)
                if len(data["photos"]) >= MAX_PHOTOS:
                    save(db, user_id, "location", data)
                    return [ask_location()]
                save(db, user_id, "photo", data)
                return [ask_photo(len(data["photos"]))]
            if lowered in SKIP_PHOTO_WORDS and data["photos"]:
                save(db, user_id, "location", data)
                return [ask_location()]
            return [ask_photo(len(data["photos"]))]

        if step == "location":
            if message.get("type") == "location":
                try:
                    lat, lng = float(message["latitude"]), float(message["longitude"])
                except (KeyError, TypeError, ValueError):
                    return [ask_location()]
                data.update({"lat": lat, "lng": lng}, **parse_thai_address(message.get("address", "")))
                save(db, user_id, "findings", data)
                return [ask_findings()]
            return [ask_location()]

        if step == "findings":
            if words:
                data["findings"] = words[:MAX_FINDINGS]
                save(db, user_id, "severity", data)
                return [ask_severity()]
            return [ask_findings()]

        if step == "severity":
            key = action.removeprefix("severity=") if action.startswith("severity=") else ""
            if not key:
                key = next((k for k, label in SEVERITIES.items() if words and words in (label, k)), "")
            if key in SEVERITIES:
                data["severity"] = key
                save(db, user_id, "confirm", data)
                return [summary(data)]
            return [ask_severity()]

        if step == "confirm":
            if action == "confirm=yes" or words in ("ยืนยัน", "ยืนยันส่ง"):
                return [submit(db, user_id, data)]
            return [summary(data)]

        clear(db, user_id)
        return [text(HELP_TEXT, [say("แจ้งปัญหา")])]

    @bp.post("/line/webhook")
    def webhook():
        secret, token = _settings()
        if not secret or not token:
            return jsonify({"error": "LINE is not configured. Set LINE_CHANNEL_SECRET and LINE_CHANNEL_ACCESS_TOKEN."}), 503
        body = request.get_data()
        if not signature_ok(body, request.headers.get("X-Line-Signature", "")):
            return jsonify({"error": "Invalid signature."}), 401
        try:
            events = json.loads(body.decode("utf-8")).get("events", [])
        except (ValueError, AttributeError):
            return jsonify({"error": "Invalid body."}), 400
        for event in events if isinstance(events, list) else []:
            if not isinstance(event, dict):
                continue
            try:
                with core.LOCK, core.write_tx() as db:
                    ensure_tables(db)
                    if already_handled(db, event):
                        continue
                    replies = handle(db, event)
            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                core.app.logger.warning("LINE event failed: %s", type(exc).__name__)
                replies = [text("ระบบขัดข้องชั่วคราว กรุณาส่งอีกครั้งครับ")]
            if replies and event.get("replyToken"):
                try:
                    line_post("/message/reply", {"replyToken": event["replyToken"], "messages": replies[:5]})
                except (urllib.error.URLError, TimeoutError, OSError) as exc:
                    core.app.logger.warning("LINE reply failed: %s", getattr(exc, "code", type(exc).__name__))
        return jsonify({"ok": True})

    return bp


def notify_status_change(pin, old_status):
    """Tell a LINE reporter that their report moved to a new status. Off unless LINE_NOTIFY_STATUS=1,
    because push messages count against the LINE Official Account's monthly quota."""
    reporter = str(pin.get("reporterId") or "")
    if not reporter.startswith("line:") or pin.get("status") == old_status:
        return False
    if os.environ.get("LINE_NOTIFY_STATUS", "").strip() not in ("1", "true", "yes", "on") or not _settings()[1]:
        return False
    label = STATUS_LABELS.get(pin.get("status"), pin.get("status"))
    try:
        line_post("/message/push", {"to": reporter.removeprefix("line:"),
                                    "messages": [text(f"อัปเดตเรื่อง {pin['id']}: สถานะเป็น \"{label}\" แล้วครับ")]})
        return True
    except (urllib.error.URLError, TimeoutError, OSError):
        return False
