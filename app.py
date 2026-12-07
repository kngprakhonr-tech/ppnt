"""Flask API and static server for the PPNT public reporting app."""

from __future__ import annotations

import hmac
import json
import os
import re
import sqlite3
import base64
import binascii
import secrets
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from threading import RLock

from flask import Flask, jsonify, make_response, redirect, render_template, request, send_from_directory, url_for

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
FIREBASE_SESSION_COOKIE = "ppnt_firebase_session"
FIREBASE_SESSION_DURATION = timedelta(days=5)
FIREBASE_RECENT_AUTH_SECONDS = 5 * 60


def firebase_mode():
    return os.environ.get("PPNT_TESTING") != "1" and bool(os.environ.get("FIREBASE_DATABASE_URL", "").strip())


def firebase_services():
    """Return Firebase Admin auth/database services, or raise a setup error."""
    project_id = os.environ.get("FIREBASE_PROJECT_ID", "").strip()
    database_url = os.environ.get("FIREBASE_DATABASE_URL", "").strip()
    if not project_id or not database_url:
        raise RuntimeError("Set FIREBASE_PROJECT_ID and FIREBASE_DATABASE_URL to enable Firebase.")
    credentials_path = os.environ.get("GOOGLE_APPLICATION_CREDENTIALS", "").strip()
    credential_file = Path(credentials_path).expanduser() if credentials_path else None
    if credential_file and not credential_file.is_absolute():
        credential_file = ROOT / credential_file
    if credential_file and not credential_file.is_file():
        raise RuntimeError("The Firebase Admin credential file was not found.")
    try:
        import firebase_admin
        from firebase_admin import auth as firebase_auth, credentials, db as firebase_db
    except ImportError as exc:
        raise RuntimeError("Install the Firebase Admin SDK with: python -m pip install -r requirements.txt") from exc
    try:
        firebase_app = firebase_admin.get_app("ppnt")
    except ValueError:
        credential = credentials.Certificate(str(credential_file)) if credential_file else credentials.ApplicationDefault()
        firebase_app = firebase_admin.initialize_app(
            credential,
            {"projectId": project_id, "databaseURL": database_url},
            name="ppnt",
        )
    return firebase_auth, firebase_db, firebase_app


def firebase_ref(path="/"):
    _, firebase_db, firebase_app = firebase_services()
    return firebase_db.reference(path, app=firebase_app)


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
    with connect() as db:
        db.execute("CREATE TABLE IF NOT EXISTS app_state (id INTEGER PRIMARY KEY CHECK(id=1), document TEXT NOT NULL)")
        db.execute("CREATE TABLE IF NOT EXISTS votes (client_id TEXT NOT NULL, pin_id TEXT NOT NULL, UNIQUE(client_id, pin_id))")
        if firebase_mode():
            return
        initialize_local_state(db)


def initialize_local_state(db):
    refs = json.loads(PRIVATE_SEED_REFS.read_text(encoding="utf-8")) if PRIVATE_SEED_REFS.exists() else {}
    if db.execute("SELECT 1 FROM app_state WHERE id=1").fetchone():
        document = read_state(db)
        changed = False
        for pin in document["pins"]:
            if pin.get("id") in refs and not pin.get("adminCompanyRef"):
                pin["adminCompanyRef"] = refs[pin["id"]]
                changed = True
        if changed:
            write_state(document, db)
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
    if firebase_mode() and db is None:
        with LOCK:
            document = firebase_ref("app_state/current").get()
            if document is None:
                document = bootstrap_firebase_state()
            return document
    if db is None:
        with connect() as conn:
            return read_state(conn)
    row = db.execute("SELECT document FROM app_state WHERE id=1").fetchone()
    if row is None:
        initialize_local_state(db)
        row = db.execute("SELECT document FROM app_state WHERE id=1").fetchone()
    return json.loads(row[0])


def write_state(document, db=None):
    if firebase_mode() and db is None:
        firebase_ref("app_state/current").set(document)
        return
    if db is None:
        with connect() as conn:
            write_state(document, conn)
        return
    db.execute("UPDATE app_state SET document=? WHERE id=1", (json.dumps(document, ensure_ascii=False),))


def bootstrap_firebase_state():
    """Seed Firebase once, importing the existing local dataset when available."""
    ref = firebase_ref("app_state/current")
    document = ref.get()
    if document is not None:
        return document
    with connect() as db:
        db.execute("CREATE TABLE IF NOT EXISTS app_state (id INTEGER PRIMARY KEY CHECK(id=1), document TEXT NOT NULL)")
        db.execute("CREATE TABLE IF NOT EXISTS votes (client_id TEXT NOT NULL, pin_id TEXT NOT NULL, UNIQUE(client_id, pin_id))")
        row = db.execute("SELECT document FROM app_state WHERE id=1").fetchone()
        if row:
            document = json.loads(row[0])
        else:
            refs = json.loads(PRIVATE_SEED_REFS.read_text(encoding="utf-8")) if PRIVATE_SEED_REFS.exists() else {}
            pins = json.loads(SEED_PATH.read_text(encoding="utf-8"))
            for pin in pins:
                if pin.get("id") in refs:
                    pin["adminCompanyRef"] = refs[pin["id"]]
            document = {
                "pins": pins,
                "pendingQueue": [],
                "auditLog": [audit("ระบบ", "นำเข้าจุดตั้งต้น", "EW-2026-001..036", "นำเข้าจุดตั้งต้นจากชุดข้อมูลโครงการ")],
            }
        ref.set(document)
        local_votes = db.execute("SELECT client_id, pin_id FROM votes").fetchall()
        if local_votes and firebase_ref("votes").get() is None:
            votes = {}
            for vote in local_votes:
                votes.setdefault(vote["client_id"], {})[vote["pin_id"]] = True
            firebase_ref("votes").set(votes)
        return document


def record_vote(client_id, pin_id):
    if firebase_mode():
        vote_ref = firebase_ref(f"votes/{client_id}/{pin_id}")
        claim = secrets.token_urlsafe(16)
        result = vote_ref.transaction(lambda value: value or claim)
        return result == claim
    with connect() as db:
        try:
            db.execute("INSERT INTO votes(client_id, pin_id) VALUES(?, ?)", (client_id, pin_id))
            return True
        except sqlite3.IntegrityError:
            return False


def clear_votes():
    if firebase_mode():
        firebase_ref("votes").delete()
        return
    with connect() as db:
        db.execute("DELETE FROM votes")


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


def firebase_web_config():
    project_id = os.environ.get("FIREBASE_PROJECT_ID", "").strip()
    config = {
        "apiKey": os.environ.get("FIREBASE_API_KEY", "").strip(),
        "authDomain": os.environ.get("FIREBASE_AUTH_DOMAIN", "").strip(),
        "projectId": project_id,
        "appId": os.environ.get("FIREBASE_APP_ID", "").strip(),
    }
    return config if all(config.values()) else None


@app.get("/login")
def login_page():
    return render_template(
        "login.html",
        error=request.args.get("error", ""),
        firebase_config=firebase_web_config(),
    )


@app.get("/auth/google")
def start_google_auth():
    return redirect(url_for("login_page"))


@app.post("/auth/session")
def create_auth_session():
    body = request.get_json(silent=True) or {}
    id_token = body.get("idToken", "")
    if not isinstance(id_token, str) or not id_token or len(id_token) > 20_000:
        return error("A valid Firebase sign-in token is required.", 400)
    try:
        firebase_auth, _, _ = firebase_services()
        decoded = firebase_auth.verify_id_token(id_token, check_revoked=True)
        auth_time = int(decoded.get("auth_time", 0))
        if not auth_time or time.time() - auth_time > FIREBASE_RECENT_AUTH_SECONDS or auth_time - time.time() > 60:
            return error("Please complete Google sign-in again, then retry.", 401)
        cookie = firebase_auth.create_session_cookie(id_token, expires_in=FIREBASE_SESSION_DURATION)
    except RuntimeError:
        return error("Firebase is not configured on this server.", 503)
    except Exception as exc:
        app.logger.info("Firebase sign-in session could not be created: %s", type(exc).__name__)
        return error("Could not verify your Firebase sign-in. Please try again.", 401)
    response = make_response(jsonify({"ok": True, "user": public_user(decoded)}))
    response.set_cookie(
        FIREBASE_SESSION_COOKIE,
        cookie,
        max_age=int(FIREBASE_SESSION_DURATION.total_seconds()),
        httponly=True,
        secure=os.environ.get("PUBLIC_BASE_URL", request.url_root).startswith("https://"),
        samesite="Lax",
        path="/",
    )
    response.headers["Cache-Control"] = "no-store"
    return response


def public_user(decoded):
    return {
        "uid": decoded.get("uid"),
        "email": decoded.get("email"),
        "name": decoded.get("name"),
        "picture": decoded.get("picture"),
    }


@app.get("/auth/me")
def auth_me():
    cookie = request.cookies.get(FIREBASE_SESSION_COOKIE, "")
    if not cookie:
        return jsonify({"authenticated": False, "user": None})
    try:
        firebase_auth, _, _ = firebase_services()
        decoded = firebase_auth.verify_session_cookie(cookie, check_revoked=True)
    except Exception:
        response = make_response(jsonify({"authenticated": False, "user": None}))
        response.delete_cookie(FIREBASE_SESSION_COOKIE, path="/", samesite="Lax")
        return response
    return jsonify({"authenticated": True, "user": public_user(decoded)})


@app.post("/auth/logout")
def auth_logout():
    response = make_response(jsonify({"ok": True}))
    response.delete_cookie(FIREBASE_SESSION_COOKIE, path="/", samesite="Lax")
    response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/")
def index():
    return send_from_directory(ROOT, "index.html")


@app.get("/<path:filename>")
def static_files(filename):
    target = (ROOT / filename).resolve()
    relative_parts = Path(filename.replace("\\", "/")).parts
    blocked_names = {
        "app.py", "ppnt.sqlite3", "seed_pins.json", "private_seed_refs.json",
        ".env", ".env.example", "firebase-adminsdk.json",
    }
    if (
        ROOT not in target.parents
        or not target.is_file()
        or target.name in blocked_names
        or "firebase-adminsdk" in target.name.lower()
        or any(part.startswith(".") for part in relative_parts)
        or target.suffix in {".sqlite", ".sqlite3", ".db"}
    ):
        return error("Not found", 404)
    if filename.replace("\\", "/") == "data/seedData.js":
        source = target.read_text(encoding="utf-8")
        source = re.sub(r"^\s*adminCompanyRef:.*\r?\n", "", source, flags=re.MULTILINE)
        return app.response_class(source, mimetype="text/javascript")
    return send_from_directory(ROOT, filename)


@app.get("/api/health")
def health():
    return jsonify({
        "ok": True,
        "adminConfigured": bool(os.environ.get("PPNT_ADMIN_TOKEN")),
        "dataStore": "firebase-realtime-database" if firebase_mode() else "local-demo",
        "firebaseAuthConfigured": bool(firebase_web_config()),
    })


@app.get("/api/state")
def get_public_state():
    return jsonify(public_state(read_state()))


@app.put("/api/state")
def update_state():
    proposed = request.get_json(silent=True)
    with LOCK:
        current = read_state()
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
        write_state(current)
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
    with LOCK:
        document = read_state()
        pin = next((item for item in document["pins"] if item.get("id") == pin_id), None)
        if not pin:
            return error("Pin not found.", 404)
        if not record_vote(client_id, pin_id):
            return jsonify({"alreadyVoted": True, "pin": public_pin(pin)})
        pin["confirmations"] = int(pin.get("confirmations", 0)) + 1
        pin["lastUpdated"] = now_date()
        document["auditLog"].insert(0, audit("ประชาชน", "ยืนยันจุดยังอยู่", pin_id, f"ยอดยืนยันรวม {pin['confirmations']}"))
        write_state(document)
    return jsonify({"alreadyVoted": False, "pin": public_pin(pin)})


@app.put("/api/admin/state")
def put_admin_state():
    if not admin_required():
        return error("Admin access is not configured or the token is incorrect.", 401)
    proposed = request.get_json(silent=True)
    if not isinstance(proposed, dict) or not isinstance(proposed.get("pins"), list) or not isinstance(proposed.get("pendingQueue"), list):
        return error("Invalid state document.", 400)
    with LOCK:
        previous = read_state()
        proposed["auditLog"] = proposed.get("auditLog", previous["auditLog"])
        write_state(proposed)
    return jsonify(proposed)


@app.post("/api/admin/reset")
def reset_demo():
    if not admin_required():
        return error("Admin access is not configured or the token is incorrect.", 401)
    with LOCK:
        clear_votes()
        document = {"pins": json.loads(SEED_PATH.read_text(encoding="utf-8")), "pendingQueue": [], "auditLog": [audit("ผู้ดูแล", "รีเซ็ตข้อมูล", "ทั้งหมด", "คืนค่าจุดตั้งต้น")]}
        write_state(document)
    return jsonify(document)


if __name__ == "__main__":
    app.run(host=os.environ.get("PPNT_HOST", "127.0.0.1"), port=int(os.environ.get("PPNT_PORT", "5000")), debug=False)
