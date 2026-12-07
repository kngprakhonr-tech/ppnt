"""Flask API and static server for the PPNT public reporting app."""

from __future__ import annotations

import hmac
import json
import os
import re
import sqlite3
import base64
import binascii
import hashlib
import secrets
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from threading import RLock

from flask import Flask, jsonify, redirect, render_template, request, session, send_from_directory, url_for

try:
    from dotenv import load_dotenv

    load_dotenv(Path(__file__).resolve().parent / ".env")
except ImportError:
    pass

ROOT = Path(__file__).resolve().parent
DB_PATH = Path(os.environ.get("PPNT_DATABASE", ROOT / "data" / "ppnt.sqlite3"))
SEED_PATH = ROOT / "data" / "seed_pins.json"
PRIVATE_SEED_REFS = ROOT / "data" / "private_seed_refs.json"
LOCK = RLock()
app = Flask(__name__, static_folder=None)
app.secret_key = os.environ.get("FLASK_SECRET_KEY") or secrets.token_hex(32)
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=os.environ.get("PUBLIC_BASE_URL", "").startswith("https://"),
)
app.config["MAX_CONTENT_LENGTH"] = 8 * 1024 * 1024
BANGKOK = timezone(timedelta(hours=7))


def connect():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DB_PATH, timeout=10)
    db.row_factory = sqlite3.Row
    return db


def now_date():
    return datetime.now(BANGKOK).date().isoformat()


def audit(actor, action, pin_id, detail):
    return {
        "actor": actor,
        "action": action,
        "pinId": pin_id,
        "detail": detail,
        "time": datetime.now(BANGKOK).strftime("%x %H:%M"),
    }


def initialize():
    refs = json.loads(PRIVATE_SEED_REFS.read_text(encoding="utf-8")) if PRIVATE_SEED_REFS.exists() else {}
    with connect() as db:
        db.execute("CREATE TABLE IF NOT EXISTS app_state (id INTEGER PRIMARY KEY CHECK(id=1), document TEXT NOT NULL)")
        db.execute("CREATE TABLE IF NOT EXISTS votes (client_id TEXT NOT NULL, pin_id TEXT NOT NULL, UNIQUE(client_id, pin_id))")
        db.execute("CREATE TABLE IF NOT EXISTS web_sessions (session_id TEXT PRIMARY KEY, access_token TEXT NOT NULL, refresh_token TEXT NOT NULL, expires_at INTEGER NOT NULL, user_json TEXT NOT NULL)")
        if db.execute("SELECT 1 FROM app_state WHERE id=1").fetchone():
            document = read_state(db)
            changed = False
            for pin in document["pins"]:
                if pin.get("id") in refs and not pin.get("adminCompanyRef"):
                    pin["adminCompanyRef"] = refs[pin["id"]]
                    changed = True
            if changed:
                write_state(db, document)
            return
        pins = json.loads(SEED_PATH.read_text(encoding="utf-8"))
        for pin in pins:
            if pin.get("id") in refs:
                pin["adminCompanyRef"] = refs[pin["id"]]
        document = {
            "pins": pins,
            "pendingQueue": [],
            "auditLog": [audit("ระบบ", "นำเข้าจุดตั้งต้น", "EW-2026-001..036", "นำเข้าจุดตั้งต้นจากชุดข้อมูลโครงการ")],
        }
        db.execute("INSERT INTO app_state(id, document) VALUES(1, ?)", (json.dumps(document, ensure_ascii=False),))


def read_state(db=None):
    if db is None:
        with connect() as conn:
            return json.loads(conn.execute("SELECT document FROM app_state WHERE id=1").fetchone()[0])
    return json.loads(db.execute("SELECT document FROM app_state WHERE id=1").fetchone()[0])


def write_state(db, document):
    db.execute("UPDATE app_state SET document=? WHERE id=1", (json.dumps(document, ensure_ascii=False),))


def public_pin(pin):
    clean = {key: value for key, value in pin.items() if key != "adminCompanyRef"}
    return clean


def mentions_business(pin):
    text = " ".join(str(pin.get(key, "")) for key in ("findings", "village", "subdistrict"))
    patterns = (r"บริษัท", r"บจก\.?", r"หจก\.?", r"จำกัด", r"มหาชน", r"\bco\.?\s*ltd\b", r"\bcorp\b", r"\binc\.?\b", r"\bmetal\b", r"\bsteel\b", r"\brecycle\b", r"โรงงาน\s*[A-Za-zก-๙]{2,}")
    return any(re.search(pattern, text, re.IGNORECASE) for pattern in patterns)


def public_state(document):
    return {"pins": [public_pin(p) for p in document["pins"]]}


def admin_required():
    expected = os.environ.get("PPNT_ADMIN_TOKEN", "")
    supplied = request.headers.get("X-Admin-Token", "")
    return bool(expected) and hmac.compare_digest(expected, supplied)


def error(message, status):
    return jsonify({"error": message}), status


def public_changes_only(current, proposed):
    """Allow public submissions and confirmations; all moderation requires the admin token."""
    if not isinstance(proposed, dict) or not isinstance(proposed.get("pins"), list):
        return False

    def valid_photo(value):
        if value is None:
            return True
        if not isinstance(value, str) or len(value) > 6_000_000 or not value.startswith("data:image/jpeg;base64,"):
            return False
        try:
            base64.b64decode(value.split(",", 1)[1], validate=True)
            return True
        except (binascii.Error, ValueError):
            return False
    old = {p["id"]: p for p in current["pins"]}
    incoming = {p.get("id"): p for p in proposed["pins"] if isinstance(p, dict)}
    if len(incoming) != len(proposed["pins"]):
        return False
    if not set(incoming).issubset(set(old) | {p.get("id") for p in proposed["pins"] if isinstance(p, dict) and p.get("confidence") == "citizen_unverified"}):
        return False
    for pin_id, previous in old.items():
        if pin_id not in incoming:
            continue
        fresh = incoming[pin_id]
        if not valid_photo(fresh.get("photoWide", previous.get("photoWide"))) or not valid_photo(fresh.get("photoClose", previous.get("photoClose"))):
            return False
        for key, value in previous.items():
            if key == "adminCompanyRef":
                continue
            if fresh.get(key) != value:
                if key == "views" and isinstance(fresh.get(key), int) and fresh[key] >= value:
                    continue
                if key == "status" and value == "reported" and fresh.get(key) == "forwarded":
                    continue
                if key in ("photoWide", "evidenceHash", "lastUpdated"):
                    continue
                return False
        if any(key not in previous and key not in ("photoWide",) for key in fresh if key != "adminCompanyRef"):
            return False
    for pin_id in set(incoming) - set(old):
        pin = incoming[pin_id]
        if pin.get("confidence") != "citizen_unverified" or pin.get("status") != "reported":
            return False
        if pin.get("id") != pin_id or not isinstance(pin.get("findings"), str) or len(pin["findings"]) > 3000:
            return False
        try:
            latitude, longitude = float(pin.get("lat")), float(pin.get("lng"))
        except (TypeError, ValueError):
            return False
        if not re.fullmatch(r"EW-\d{4}-[0-9A-F]{8}", pin_id) or not (-90 <= latitude <= 90) or not (-180 <= longitude <= 180):
            return False
        if not all(isinstance(pin.get(field), str) and len(pin[field]) <= 200 for field in ("province", "district", "subdistrict", "village")):
            return False
        if not valid_photo(pin.get("photoWide")) or not valid_photo(pin.get("photoClose")):
            return False
    return True


initialize()


def auth_config():
    base_url = os.environ.get("SUPABASE_URL", "https://zcsjwyiqpjxemlgryzgb.supabase.co").rstrip("/")
    api_key = os.environ.get("SUPABASE_ANON_KEY", "").strip()
    return base_url, api_key


def auth_callback_url():
    base = os.environ.get("PUBLIC_BASE_URL", request.url_root.rstrip("/"))
    return base.rstrip("/") + url_for("auth_callback")


def auth_json_request(path, payload, api_key, access_token=None):
    base_url, _ = auth_config()
    headers = {"apikey": api_key, "Content-Type": "application/json"}
    if access_token:
        headers["Authorization"] = f"Bearer {access_token}"
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(base_url + path, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=15) as response:
            return json.loads(response.read().decode("utf-8"))
    except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
        app.logger.warning("Supabase Auth request failed: %s", getattr(exc, "code", type(exc).__name__))
        raise ValueError("Supabase authentication request failed.") from exc


def load_auth_session():
    session_id = session.get("auth_session_id")
    if not session_id:
        return None
    with connect() as db:
        row = db.execute("SELECT * FROM web_sessions WHERE session_id=?", (session_id,)).fetchone()
        if not row:
            session.pop("auth_session_id", None)
            return None
        if row["expires_at"] <= int(time.time()) + 30:
            _, api_key = auth_config()
            if not api_key:
                return None
            try:
                token = auth_json_request("/auth/v1/token?grant_type=refresh_token", {"refresh_token": row["refresh_token"]}, api_key)
            except ValueError:
                db.execute("DELETE FROM web_sessions WHERE session_id=?", (session_id,))
                session.pop("auth_session_id", None)
                return None
            expires_at = int(time.time()) + int(token.get("expires_in", 3600))
            user = token.get("user") or json.loads(row["user_json"])
            db.execute("UPDATE web_sessions SET access_token=?, refresh_token=?, expires_at=?, user_json=? WHERE session_id=?",
                       (token["access_token"], token.get("refresh_token", row["refresh_token"]), expires_at, json.dumps(user), session_id))
            return {"user": user, "access_token": token["access_token"]}
        return {"user": json.loads(row["user_json"]), "access_token": row["access_token"]}


@app.get("/login")
def login_page():
    return render_template("login.html", error=request.args.get("error", ""))


@app.get("/auth/google")
def start_google_auth():
    _, api_key = auth_config()
    if not api_key:
        return redirect(url_for("login_page", error="Login is not configured yet. Set SUPABASE_ANON_KEY in .env."))
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")
    state = secrets.token_urlsafe(32)
    session["oauth_state"] = state
    session["oauth_verifier"] = verifier
    callback = auth_callback_url() + "?" + urllib.parse.urlencode({"state": state})
    params = urllib.parse.urlencode({
        "provider": "google", "redirect_to": callback,
        "code_challenge": challenge, "code_challenge_method": "s256", "apikey": api_key,
    })
    base_url, _ = auth_config()
    return redirect(f"{base_url}/auth/v1/authorize?{params}")


@app.get("/auth/callback")
def auth_callback():
    provider_error = request.args.get("error_description") or request.args.get("error")
    if provider_error:
        return redirect(url_for("login_page", error="Google sign-in did not complete. Please try again."))
    state = request.args.get("state", "")
    expected_state = session.pop("oauth_state", "")
    verifier = session.pop("oauth_verifier", "")
    code = request.args.get("code", "")
    if not state or not hmac.compare_digest(state, expected_state) or not verifier or not code:
        return redirect(url_for("login_page", error="Sign-in verification failed. Please try again."))
    _, api_key = auth_config()
    if not api_key:
        return redirect(url_for("login_page", error="Login is not configured yet."))
    try:
        token = auth_json_request("/auth/v1/token?grant_type=pkce", {"auth_code": code, "code_verifier": verifier}, api_key)
    except ValueError:
        return redirect(url_for("login_page", error="Could not finish sign-in. Please try again."))
    if not token.get("access_token") or not token.get("refresh_token") or not token.get("user"):
        return redirect(url_for("login_page", error="The sign-in provider returned an incomplete session."))
    session_id = secrets.token_urlsafe(32)
    expires_at = int(time.time()) + int(token.get("expires_in", 3600))
    with connect() as db:
        db.execute("INSERT INTO web_sessions(session_id, access_token, refresh_token, expires_at, user_json) VALUES(?, ?, ?, ?, ?)",
                   (session_id, token["access_token"], token["refresh_token"], expires_at, json.dumps(token["user"])))
    session.clear()
    session["auth_session_id"] = session_id
    return redirect(url_for("login_page", signed_in="1"))


@app.get("/auth/me")
def auth_me():
    current = load_auth_session()
    return jsonify({"authenticated": bool(current), "user": current["user"] if current else None})


@app.post("/auth/logout")
def auth_logout():
    session_id = session.pop("auth_session_id", None)
    if session_id:
        with connect() as db:
            row = db.execute("SELECT access_token FROM web_sessions WHERE session_id=?", (session_id,)).fetchone()
            db.execute("DELETE FROM web_sessions WHERE session_id=?", (session_id,))
        _, api_key = auth_config()
        if row and api_key:
            try:
                base_url, _ = auth_config()
                req = urllib.request.Request(base_url + "/auth/v1/logout", headers={"apikey": api_key, "Authorization": f"Bearer {row['access_token']}"}, method="POST")
                with urllib.request.urlopen(req, timeout=10):
                    pass
            except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError):
                app.logger.info("Supabase logout could not be reached; local session was cleared.")
    return jsonify({"ok": True})


@app.get("/")
def index():
    return send_from_directory(ROOT, "index.html")


@app.get("/<path:filename>")
def static_files(filename):
    target = (ROOT / filename).resolve()
    if ROOT not in target.parents or not target.is_file() or target.name in {"app.py", "ppnt.sqlite3", "seed_pins.json"}:
        return error("Not found", 404)
    if filename.replace("\\", "/") == "data/seedData.js":
        source = target.read_text(encoding="utf-8")
        source = re.sub(r"^\s*adminCompanyRef:.*\r?\n", "", source, flags=re.MULTILINE)
        return app.response_class(source, mimetype="text/javascript")
    return send_from_directory(ROOT, filename)


@app.get("/api/health")
def health():
    return jsonify({"ok": True, "adminConfigured": bool(os.environ.get("PPNT_ADMIN_TOKEN"))})


@app.get("/api/state")
def get_public_state():
    return jsonify(public_state(read_state()))


@app.put("/api/state")
def update_state():
    proposed = request.get_json(silent=True)
    with LOCK, connect() as db:
        current = read_state(db)
        if not admin_required():
            if not public_changes_only(current, proposed):
                return error("This change requires admin access.", 403)
            original = {p["id"]: p for p in current["pins"]}
            previous_ids = set(original)
            incoming = {p["id"]: p for p in proposed["pins"]}
            pins = []
            server_held = []
            public_events = []
            for pin_id, saved in original.items():
                fresh = incoming.get(pin_id)
                if fresh:
                    if fresh.get("status") == "forwarded" and saved.get("status") == "reported":
                        public_events.append(audit("ประชาชน", "ส่งต่อ Traffy Fondue", pin_id, "เปลี่ยนสถานะเป็นส่งต่อแล้ว"))
                    if fresh.get("evidenceHash") != saved.get("evidenceHash"):
                        public_events.append(audit("ประชาชน", "เพิ่มภาพติดตามผล", pin_id, "เพิ่มหลักฐานภาพใหม่"))
                    for key in ("views", "status", "photoWide", "evidenceHash", "lastUpdated"):
                        if key in fresh:
                            saved[key] = fresh[key]
                pins.append(saved)
            for pin_id in incoming.keys() - previous_ids:
                pin = dict(incoming[pin_id])
                pin.pop("adminCompanyRef", None)
                if mentions_business(pin):
                    pin["adminCompanyRef"] = "ตรวจพบคำระบุธุรกิจ รอผู้ดูแลกลั่นกรอง"
                    server_held.append(pin)
                else:
                    pins.insert(0, pin)
            current["pins"] = pins
            old_queue = {p["id"]: p for p in current["pendingQueue"]}
            current["pendingQueue"] = list(old_queue.values()) + server_held
            prior_ids = previous_ids | set(old_queue)
            new_items = [p for p in current["pins"] + current["pendingQueue"] if p.get("id") not in prior_ids]
            current["auditLog"] = public_events + [audit("ประชาชน", "ส่งรายงานใหม่", p["id"], p.get("province", "")) for p in new_items] + current["auditLog"]
        else:
            if not isinstance(proposed, dict) or not isinstance(proposed.get("pins"), list) or not isinstance(proposed.get("pendingQueue", []), list):
                return error("Invalid state document.", 400)
            current["pins"] = proposed["pins"]
            current["pendingQueue"] = proposed.get("pendingQueue", current["pendingQueue"])
            current["auditLog"] = proposed.get("auditLog", current["auditLog"])
        write_state(db, current)
    return jsonify(public_state(current))


@app.get("/api/admin/state")
def get_admin_state():
    if not admin_required():
        return error("Admin access is not configured or the token is incorrect.", 401)
    return jsonify(read_state())


@app.post("/api/pins/<pin_id>/confirm")
def confirm_pin(pin_id):
    body = request.get_json(silent=True) or {}
    client_id = body.get("clientId", "")
    if not isinstance(client_id, str) or not re.fullmatch(r"[A-Za-z0-9-]{20,64}", client_id):
        return error("Invalid client ID.", 400)
    with LOCK, connect() as db:
        document = read_state(db)
        pin = next((item for item in document["pins"] if item.get("id") == pin_id), None)
        if not pin:
            return error("Pin not found.", 404)
        try:
            db.execute("INSERT INTO votes(client_id, pin_id) VALUES(?, ?)", (client_id, pin_id))
        except sqlite3.IntegrityError:
            return jsonify({"alreadyVoted": True, "pin": public_pin(pin)})
        pin["confirmations"] = int(pin.get("confirmations", 0)) + 1
        pin["lastUpdated"] = now_date()
        document["auditLog"].insert(0, audit("ประชาชน", "ยืนยันจุดยังอยู่", pin_id, f"ยอดยืนยันรวม {pin['confirmations']}"))
        write_state(db, document)
    return jsonify({"alreadyVoted": False, "pin": public_pin(pin)})


@app.put("/api/admin/state")
def put_admin_state():
    if not admin_required():
        return error("Admin access is not configured or the token is incorrect.", 401)
    proposed = request.get_json(silent=True)
    if not isinstance(proposed, dict) or not isinstance(proposed.get("pins"), list) or not isinstance(proposed.get("pendingQueue"), list):
        return error("Invalid state document.", 400)
    with LOCK, connect() as db:
        previous = read_state(db)
        proposed["auditLog"] = proposed.get("auditLog", previous["auditLog"])
        write_state(db, proposed)
    return jsonify(proposed)


@app.post("/api/admin/reset")
def reset_demo():
    if not admin_required():
        return error("Admin access is not configured or the token is incorrect.", 401)
    with LOCK, connect() as db:
        db.execute("DELETE FROM votes")
        document = {"pins": json.loads(SEED_PATH.read_text(encoding="utf-8")), "pendingQueue": [], "auditLog": [audit("ผู้ดูแล", "รีเซ็ตข้อมูล", "ทั้งหมด", "คืนค่าจุดตั้งต้น")]}
        write_state(db, document)
    return jsonify(document)


if __name__ == "__main__":
    app.run(host=os.environ.get("PPNT_HOST", "127.0.0.1"), port=int(os.environ.get("PPNT_PORT", "5000")), debug=False)
