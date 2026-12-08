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


PRIVATE_PIN_KEYS = frozenset({"adminCompanyRef", "reporterId", "reporterEmail"})


def public_pin(pin):
    clean = {key: value for key, value in pin.items() if key not in PRIVATE_PIN_KEYS}
    return clean


def mentions_business(pin):
    text = " ".join(str(pin.get(key, "")) for key in ("findings", "village", "subdistrict"))
    patterns = (r"บริษัท", r"บจก\.?", r"หจก\.?", r"จำกัด", r"มหาชน", r"\bco\.?\s*ltd\b", r"\bcorp\b", r"\binc\.?\b", r"\bmetal\b", r"\bsteel\b", r"\brecycle\b", r"โรงงาน\s*[A-Za-zก-๙]{2,}")
    return any(re.search(pattern, text, re.IGNORECASE) for pattern in patterns)


def public_state(document):
    return {"pins": [public_pin(p) for p in document["pins"]]}


def admin_emails():
    raw = os.environ.get("PPNT_ADMIN_EMAILS", "")
    return {item.strip().lower() for item in raw.split(",") if item.strip()}


def login_required_for_writes():
    return os.environ.get("PPNT_REQUIRE_LOGIN", "").strip().lower() in ("1", "true", "yes", "on")


def same_origin_request():
    """Refuse cookie-authenticated writes sent from another site's page."""
    origin = request.headers.get("Origin")
    if not origin:
        return request.headers.get("Sec-Fetch-Site", "same-origin") in ("same-origin", "none")
    allowed = {request.host_url.rstrip("/")}
    public_base = os.environ.get("PUBLIC_BASE_URL", "").rstrip("/")
    if public_base:
        allowed.add(public_base)
    return origin.rstrip("/") in allowed


def user_is_admin(user):
    if not user:
        return False
    email = str(user.get("email") or "").lower()
    confirmed = user.get("email_confirmed_at") or user.get("confirmed_at")
    return bool(email and confirmed and email in admin_emails())


def admin_actor():
    """Who is acting as admin: the account's email, the shared token, or None."""
    expected = os.environ.get("PPNT_ADMIN_TOKEN", "")
    supplied = request.headers.get("X-Admin-Token", "")
    if expected and supplied and hmac.compare_digest(expected, supplied):
        return "ผู้ดูแล (token)"
    if not admin_emails():
        return None
    current = load_auth_session()
    if current and user_is_admin(current["user"]):
        if request.method not in ("GET", "HEAD") and not same_origin_request():
            return None
        return current["user"]["email"]
    return None


def admin_required():
    return admin_actor() is not None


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
            if key in PRIVATE_PIN_KEYS:
                continue
            if fresh.get(key) != value:
                if key == "views" and isinstance(fresh.get(key), int) and fresh[key] >= value:
                    continue
                if key == "status" and value == "reported" and fresh.get(key) == "forwarded":
                    continue
                if key in ("photoWide", "evidenceHash", "lastUpdated"):
                    continue
                return False
        if any(key not in previous and key not in ("photoWide",) for key in fresh if key not in PRIVATE_PIN_KEYS):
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


EMAIL_RE = re.compile(r"[^@\s]{1,64}@[^@\s]{1,255}\.[^@\s]{2,63}")
PASSWORD_MIN, PASSWORD_MAX = 8, 72  # Supabase (bcrypt) ignores bytes beyond 72.
AUTH_FLOWS = ("google", "signup", "recovery")
LOGIN_MODES = ("signin", "signup", "forgot")
RATE_HITS = {}


class AuthError(ValueError):
    """A failed Supabase Auth call, with the HTTP status and Supabase error code when known."""

    def __init__(self, message, status=None, code=None):
        super().__init__(message)
        self.status = status
        self.code = code


def auth_config():
    base_url = os.environ.get("SUPABASE_URL", "https://zcsjwyiqpjxemlgryzgb.supabase.co").rstrip("/")
    api_key = os.environ.get("SUPABASE_ANON_KEY", "").strip()
    return base_url, api_key


def auth_callback_url():
    base = os.environ.get("PUBLIC_BASE_URL", request.url_root.rstrip("/"))
    return base.rstrip("/") + url_for("auth_callback")


def auth_json_request(path, payload, api_key, access_token=None, method="POST"):
    base_url, _ = auth_config()
    headers = {"apikey": api_key, "Content-Type": "application/json"}
    if access_token:
        headers["Authorization"] = f"Bearer {access_token}"
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(base_url + path, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as response:
            raw = response.read().decode("utf-8")
            return json.loads(raw) if raw.strip() else {}
    except urllib.error.HTTPError as exc:
        code = None
        try:
            detail = json.loads(exc.read().decode("utf-8"))
            code = detail.get("error_code") or detail.get("error")
        except (ValueError, AttributeError, OSError):
            pass
        app.logger.warning("Supabase Auth request failed: %s %s", exc.code, code or "")
        raise AuthError("Supabase authentication request failed.", exc.code, str(code) if code else None) from exc
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
        app.logger.warning("Supabase Auth request failed: %s", type(exc).__name__)
        raise AuthError("Supabase authentication request failed.") from exc


def begin_pkce(flow):
    """Store a fresh PKCE verifier and state in the session; return (challenge, callback URL)."""
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")
    state = secrets.token_urlsafe(32)
    session["oauth_state"] = state
    session["oauth_verifier"] = verifier
    query = {"state": state} if flow == "google" else {"state": state, "flow": flow}
    return challenge, auth_callback_url() + "?" + urllib.parse.urlencode(query)


def store_auth_session(token):
    """Keep Supabase tokens server-side and give the browser only a random session id."""
    session_id = secrets.token_urlsafe(32)
    expires_at = int(time.time()) + int(token.get("expires_in", 3600))
    with connect() as db:
        db.execute("INSERT INTO web_sessions(session_id, access_token, refresh_token, expires_at, user_json) VALUES(?, ?, ?, ?, ?)",
                   (session_id, token["access_token"], token["refresh_token"], expires_at, json.dumps(token["user"])))
    session.clear()
    session["auth_session_id"] = session_id
    return session_id


def is_complete_session(token):
    return bool(token.get("access_token") and token.get("refresh_token") and token.get("user"))


def csrf_token():
    if "csrf_token" not in session:
        session["csrf_token"] = secrets.token_urlsafe(32)
    return session["csrf_token"]


def csrf_ok():
    # Cross-site pages cannot send a JSON body without a CORS preflight, which this app never grants.
    if request.is_json:
        return True
    supplied = request.form.get("csrf_token", "")
    expected = session.get("csrf_token", "")
    return bool(expected) and hmac.compare_digest(expected, supplied)


def rate_limited(bucket, limit, window_seconds):
    key = (bucket, request.remote_addr or "unknown")
    now = time.time()
    with LOCK:
        hits = [moment for moment in RATE_HITS.get(key, []) if now - moment < window_seconds]
        if len(hits) >= limit:
            RATE_HITS[key] = hits
            return True
        hits.append(now)
        RATE_HITS[key] = hits
        return False


def auth_form():
    data = request.get_json(silent=True) if request.is_json else request.form
    data = data if isinstance(data, dict) or hasattr(data, "get") else {}
    email = str(data.get("email") or "").strip().lower()
    password = str(data.get("password") or "")
    name = str(data.get("name") or "").strip()[:100]
    return email, password, name


def auth_reply(status, mode="signin", error_message="", notice="", data=None, target=None):
    """Answer JSON clients with JSON and HTML forms with a redirect back to the right page."""
    if request.is_json:
        body = {"ok": not error_message}
        if error_message:
            body["error"] = error_message
        if notice:
            body["message"] = notice
        body.update(data or {})
        return jsonify(body), status
    if target:
        return redirect(target)
    params = {"mode": mode} if mode != "signin" else {}
    if error_message:
        params["error"] = error_message
    if notice:
        params["notice"] = notice
    return redirect(url_for("login_page", **params))


def password_problem(password):
    if len(password) < PASSWORD_MIN:
        return f"Password must be at least {PASSWORD_MIN} characters."
    if len(password.encode("utf-8")) > PASSWORD_MAX:
        return f"Password must be at most {PASSWORD_MAX} bytes."
    return ""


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
    mode = request.args.get("mode", "signin")
    return render_template(
        "login.html",
        error=request.args.get("error", ""),
        notice=request.args.get("notice", ""),
        mode=mode if mode in LOGIN_MODES else "signin",
        csrf_token=csrf_token(),
        password_min=PASSWORD_MIN,
    )


@app.get("/auth/google")
def start_google_auth():
    _, api_key = auth_config()
    if not api_key:
        return redirect(url_for("login_page", error="Login is not configured yet. Set SUPABASE_ANON_KEY in .env."))
    challenge, callback = begin_pkce("google")
    params = urllib.parse.urlencode({
        "provider": "google", "redirect_to": callback,
        "code_challenge": challenge, "code_challenge_method": "s256", "apikey": api_key,
    })
    base_url, _ = auth_config()
    return redirect(f"{base_url}/auth/v1/authorize?{params}")


@app.post("/auth/signup")
def email_signup():
    if not csrf_ok():
        return auth_reply(400, "signup", "Your form expired. Please try again.")
    _, api_key = auth_config()
    if not api_key:
        return auth_reply(503, "signup", "Login is not configured yet. Set SUPABASE_ANON_KEY in .env.")
    if rate_limited("signup", 5, 600):
        return auth_reply(429, "signup", "Too many attempts. Please wait a few minutes and try again.")
    email, password, name = auth_form()
    if not EMAIL_RE.fullmatch(email):
        return auth_reply(400, "signup", "Enter a valid email address.")
    problem = password_problem(password)
    if problem:
        return auth_reply(400, "signup", problem)
    challenge, callback = begin_pkce("signup")
    payload = {"email": email, "password": password, "code_challenge": challenge, "code_challenge_method": "s256"}
    if name:
        payload["data"] = {"full_name": name}
    try:
        result = auth_json_request("/auth/v1/signup?" + urllib.parse.urlencode({"redirect_to": callback}), payload, api_key)
    except AuthError as exc:
        if exc.code == "weak_password":
            return auth_reply(400, "signup", "That password is too weak. Use a longer password that is hard to guess.")
        if exc.code in ("user_already_exists", "email_exists"):
            return auth_reply(409, "signin", "An account with this email already exists. Sign in instead.")
        if exc.status == 429:
            return auth_reply(429, "signup", "Too many attempts. Please wait a few minutes and try again.")
        return auth_reply(502, "signup", "Could not create the account. Please try again.")
    if is_complete_session(result):
        store_auth_session(result)
        return auth_reply(201, data={"user": result["user"]}, target=url_for("login_page", signed_in="1"))
    # Email confirmation is on: Supabase sent a link. The same message is shown whether or not the
    # address was already registered, so the form cannot be used to find out who has an account.
    return auth_reply(202, "signin", notice="Check your email for a link to confirm your account, then sign in.")


@app.post("/auth/login")
def email_login():
    if not csrf_ok():
        return auth_reply(400, "signin", "Your form expired. Please try again.")
    _, api_key = auth_config()
    if not api_key:
        return auth_reply(503, "signin", "Login is not configured yet. Set SUPABASE_ANON_KEY in .env.")
    if rate_limited("login", 10, 600):
        return auth_reply(429, "signin", "Too many attempts. Please wait a few minutes and try again.")
    email, password, _ = auth_form()
    if not EMAIL_RE.fullmatch(email) or not password:
        return auth_reply(400, "signin", "Enter your email and password.")
    try:
        token = auth_json_request("/auth/v1/token?grant_type=password", {"email": email, "password": password}, api_key)
    except AuthError as exc:
        if exc.code == "email_not_confirmed":
            return auth_reply(403, "signin", "Confirm your email first. Check your inbox for the link we sent.")
        if exc.status in (400, 401, 422):
            return auth_reply(401, "signin", "Incorrect email or password.")
        if exc.status == 429:
            return auth_reply(429, "signin", "Too many attempts. Please wait a few minutes and try again.")
        return auth_reply(502, "signin", "Could not sign in right now. Please try again.")
    if not is_complete_session(token):
        return auth_reply(502, "signin", "The sign-in provider returned an incomplete session.")
    store_auth_session(token)
    return auth_reply(200, data={"user": token["user"]}, target=url_for("login_page", signed_in="1"))


@app.post("/auth/forgot")
def forgot_password():
    if not csrf_ok():
        return auth_reply(400, "forgot", "Your form expired. Please try again.")
    _, api_key = auth_config()
    if not api_key:
        return auth_reply(503, "forgot", "Login is not configured yet. Set SUPABASE_ANON_KEY in .env.")
    if rate_limited("forgot", 5, 600):
        return auth_reply(429, "forgot", "Too many attempts. Please wait a few minutes and try again.")
    email, _, _ = auth_form()
    if not EMAIL_RE.fullmatch(email):
        return auth_reply(400, "forgot", "Enter a valid email address.")
    challenge, callback = begin_pkce("recovery")
    try:
        auth_json_request("/auth/v1/recover?" + urllib.parse.urlencode({"redirect_to": callback}),
                          {"email": email, "code_challenge": challenge, "code_challenge_method": "s256"}, api_key)
    except AuthError as exc:
        if exc.status == 429:
            return auth_reply(429, "forgot", "Too many attempts. Please wait a few minutes and try again.")
        if exc.status is None or exc.status >= 500:
            return auth_reply(502, "forgot", "Could not send the email right now. Please try again.")
        # Any other refusal gets the normal answer, so the form does not reveal which emails have accounts.
    return auth_reply(202, "signin", notice="If an account uses that email, we sent a link to reset the password. Open it in this browser.")


@app.get("/auth/callback")
def auth_callback():
    flow = request.args.get("flow", "google")
    flow = flow if flow in AUTH_FLOWS else "google"
    provider_error = request.args.get("error_description") or request.args.get("error")
    if provider_error:
        messages = {
            "google": "Google sign-in did not complete. Please try again.",
            "signup": "That confirmation link is invalid or has expired. Sign in to get a new one.",
            "recovery": "That reset link is invalid or has expired. Ask for a new one.",
        }
        return redirect(url_for("login_page", error=messages[flow], **({"mode": "forgot"} if flow == "recovery" else {})))
    state = request.args.get("state", "")
    expected_state = session.pop("oauth_state", "")
    verifier = session.pop("oauth_verifier", "")
    code = request.args.get("code", "")
    if not state or not hmac.compare_digest(state, expected_state) or not verifier or not code:
        if flow == "signup" and code:
            # Supabase confirms the address before redirecting; the code can only be exchanged in the
            # browser that started sign-up. In any other browser, the person just signs in.
            return redirect(url_for("login_page", notice="Your email is confirmed. Please sign in."))
        if flow == "recovery":
            return redirect(url_for("login_page", mode="forgot", error="Open the reset link in the same browser where you asked for it, or ask for a new one."))
        return redirect(url_for("login_page", error="Sign-in verification failed. Please try again."))
    _, api_key = auth_config()
    if not api_key:
        return redirect(url_for("login_page", error="Login is not configured yet."))
    try:
        token = auth_json_request("/auth/v1/token?grant_type=pkce", {"auth_code": code, "code_verifier": verifier}, api_key)
    except ValueError:
        return redirect(url_for("login_page", error="Could not finish sign-in. Please try again."))
    if not is_complete_session(token):
        return redirect(url_for("login_page", error="The sign-in provider returned an incomplete session."))
    store_auth_session(token)
    if flow == "recovery":
        session["password_reset"] = True
        return redirect(url_for("reset_password_page"))
    return redirect(url_for("login_page", signed_in="1"))


@app.get("/reset-password")
def reset_password_page():
    if not session.get("password_reset") or not load_auth_session():
        return redirect(url_for("login_page", mode="forgot", error="Your reset link has expired. Ask for a new one."))
    return render_template("reset_password.html", error=request.args.get("error", ""),
                           csrf_token=csrf_token(), password_min=PASSWORD_MIN)


@app.post("/auth/reset-password")
def reset_password():
    if not csrf_ok():
        return auth_reply(400, error_message="Your form expired. Please try again.",
                          target=url_for("reset_password_page", error="Your form expired. Please try again."))
    current = load_auth_session()
    if not session.get("password_reset") or not current:
        return auth_reply(401, "forgot", "Your reset link has expired. Ask for a new one.")
    _, password, _ = auth_form()
    problem = password_problem(password)
    if problem:
        return auth_reply(400, error_message=problem, target=url_for("reset_password_page", error=problem))
    _, api_key = auth_config()
    try:
        auth_json_request("/auth/v1/user", {"password": password}, api_key, current["access_token"], method="PUT")
    except AuthError as exc:
        if exc.code == "same_password":
            message = "Choose a password different from your old one."
        elif exc.code == "weak_password":
            message = "That password is too weak. Use a longer password that is hard to guess."
        else:
            message = "Could not change the password. Please try again."
        return auth_reply(400 if exc.code else 502, error_message=message, target=url_for("reset_password_page", error=message))
    session.pop("password_reset", None)
    return auth_reply(200, notice="Your password has been changed.",
                      target=url_for("login_page", signed_in="1", notice="Your password has been changed."))


@app.get("/auth/me")
def auth_me():
    current = load_auth_session()
    user = current["user"] if current else None
    return jsonify({"authenticated": bool(current), "user": user, "isAdmin": user_is_admin(user),
                    "loginRequired": login_required_for_writes()})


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


# Only the frontend's own files are served. Everything else in the project folder (.env, .git,
# the SQLite database, private seed notes, tests, source code) must never be reachable over HTTP.
PUBLIC_FILES = frozenset({"index.html", "styles.css", "data/seedData.js"})
PUBLIC_DIRS = ("js/", "assets/")
PUBLIC_SUFFIXES = frozenset({".js", ".css", ".jpg", ".jpeg", ".png", ".svg", ".webp", ".gif", ".ico", ".woff", ".woff2"})


def is_public_file(filename):
    normalized = filename.replace("\\", "/")
    if any(part in ("", ".", "..") or part.startswith(".") for part in normalized.split("/")):
        return False
    if normalized in PUBLIC_FILES:
        return True
    return normalized.startswith(PUBLIC_DIRS) and Path(normalized).suffix.lower() in PUBLIC_SUFFIXES


@app.get("/<path:filename>")
def static_files(filename):
    target = (ROOT / filename).resolve()
    if not is_public_file(filename) or ROOT not in target.parents or not target.is_file():
        return error("Not found", 404)
    if filename.replace("\\", "/") == "data/seedData.js":
        source = target.read_text(encoding="utf-8")
        source = re.sub(r"^\s*adminCompanyRef:.*\r?\n", "", source, flags=re.MULTILINE)
        return app.response_class(source, mimetype="text/javascript")
    return send_from_directory(ROOT, filename)


@app.get("/api/health")
def health():
    return jsonify({"ok": True, "adminConfigured": bool(os.environ.get("PPNT_ADMIN_TOKEN") or admin_emails()),
                    "loginRequired": login_required_for_writes()})


@app.get("/api/state")
def get_public_state():
    return jsonify(public_state(read_state()))


@app.put("/api/state")
def update_state():
    proposed = request.get_json(silent=True)
    actor = admin_actor()
    reporter = None
    if actor is None:
        account = load_auth_session()
        reporter = account["user"] if account else None
        if reporter is None and login_required_for_writes():
            return error("Sign in to report or update a pin.", 401)
        if reporter is not None and not same_origin_request():
            return error("Cross-site requests are not allowed.", 403)
    with LOCK, connect() as db:
        current = read_state(db)
        if actor is None:
            if not public_changes_only(current, proposed):
                return error("This change requires admin access.", 403)
            citizen = "ประชาชน" if reporter is None else f"ประชาชน ({reporter.get('email') or reporter.get('id')})"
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
                        public_events.append(audit(citizen, "ส่งต่อ Traffy Fondue", pin_id, "เปลี่ยนสถานะเป็นส่งต่อแล้ว"))
                    if fresh.get("evidenceHash") != saved.get("evidenceHash"):
                        public_events.append(audit(citizen, "เพิ่มภาพติดตามผล", pin_id, "เพิ่มหลักฐานภาพใหม่"))
                    for key in ("views", "status", "photoWide", "evidenceHash", "lastUpdated"):
                        if key in fresh:
                            saved[key] = fresh[key]
                pins.append(saved)
            for pin_id in incoming.keys() - previous_ids:
                pin = {key: value for key, value in incoming[pin_id].items() if key not in PRIVATE_PIN_KEYS}
                if reporter is not None:
                    pin["reporterId"] = reporter.get("id")
                    pin["reporterEmail"] = reporter.get("email")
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
            current["auditLog"] = public_events + [audit(citizen, "ส่งรายงานใหม่", p["id"], p.get("province", "")) for p in new_items] + current["auditLog"]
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
        return error("Admin access is not configured, or sign in with an admin account or send the admin token.", 401)
    return jsonify(read_state())


@app.post("/api/pins/<pin_id>/confirm")
def confirm_pin(pin_id):
    body = request.get_json(silent=True) or {}
    account = load_auth_session()
    if account:
        if not same_origin_request():
            return error("Cross-site requests are not allowed.", 403)
        # One confirmation per account, whichever browser or device it comes from.
        client_id = "user:" + str(account["user"].get("id"))
        citizen = f"ประชาชน ({account['user'].get('email') or account['user'].get('id')})"
    else:
        if login_required_for_writes():
            return error("Sign in to confirm a pin.", 401)
        client_id = body.get("clientId", "")
        citizen = "ประชาชน"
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
        document["auditLog"].insert(0, audit(citizen, "ยืนยันจุดยังอยู่", pin_id, f"ยอดยืนยันรวม {pin['confirmations']}"))
        write_state(db, document)
    return jsonify({"alreadyVoted": False, "pin": public_pin(pin)})


@app.put("/api/admin/state")
def put_admin_state():
    if not admin_required():
        return error("Admin access is not configured, or sign in with an admin account or send the admin token.", 401)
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
    actor = admin_actor()
    if actor is None:
        return error("Admin access is not configured, or sign in with an admin account or send the admin token.", 401)
    with LOCK, connect() as db:
        db.execute("DELETE FROM votes")
        document = {"pins": json.loads(SEED_PATH.read_text(encoding="utf-8")), "pendingQueue": [], "auditLog": [audit(actor, "รีเซ็ตข้อมูล", "ทั้งหมด", "คืนค่าจุดตั้งต้น")]}
        write_state(db, document)
    return jsonify(document)


if __name__ == "__main__":
    app.run(host=os.environ.get("PPNT_HOST", "127.0.0.1"), port=int(os.environ.get("PPNT_PORT", "5000")), debug=False)
