# ฟังหน่อย (PPNT)

Interactive public dashboard for reporting and tracking suspected e-waste locations in Thailand. The Flask server serves the existing HTML/CSS/JavaScript frontend, provides a JSON API, and stores shared state in SQLite.

## Run locally

Requires Python 3.9 or newer.

```powershell
py -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
Copy-Item .env.example .env
# Edit .env and set SUPABASE_ANON_KEY, FLASK_SECRET_KEY, and PPNT_ADMIN_TOKEN.
python app.py
```

Open <http://127.0.0.1:5000>. The database is created at `data/ppnt.sqlite3` on first run and seeded from `data/seed_pins.json`. Keep the admin token private. Set `PPNT_ADMIN_TOKEN` in the server environment before starting the app; without it, the admin dashboard is locked. The dashboard asks for this token when opened.

Optional internal notes for the 36 seed pins can be kept in `data/private_seed_refs.json` as a JSON object mapping pin IDs to notes. Git ignores this file, and the Flask server merges it into the private admin data. If the file is absent, public reporting still works and those seed-note cells are blank.

## Google sign-in

Open <http://127.0.0.1:5000/login> for the separate sign-in page. First-time Google sign-in creates a Supabase Auth user when sign-ups are enabled. The existing dashboard frontend is not changed.

To enable Google sign-in:

1. In Supabase **Authentication → Sign In / Providers → Google**, enable Google and add the OAuth Client ID and Client Secret from Google Cloud.
2. In Google Cloud, add `https://lvvewxadejdwfowzjpsx.supabase.co/auth/v1/callback` as an authorized redirect URI.
3. In Supabase **Authentication → URL Configuration**, allow `http://127.0.0.1:5000/auth/callback` as a redirect URL.
4. Put the project's publishable (or legacy anon) API key in `SUPABASE_ANON_KEY` in `.env`. Set `PUBLIC_BASE_URL` to your public HTTPS origin after deployment, then allow its `/auth/callback` URL in Supabase.

The Flask app stores OAuth tokens in its SQLite database and gives the browser only a random session cookie. Set a stable, long random `FLASK_SECRET_KEY` for the server so sessions remain valid across restarts. Do not commit `.env` or any Google Client Secret.

To use a different database file, set `PPNT_DATABASE` to its path. Set `PPNT_HOST` and `PPNT_PORT` to change the bind address and port.

## Email and password sign-in

The email endpoints accept HTML form posts (with the page's `csrf_token`) or JSON bodies, and answer JSON requests with JSON. Supabase stores and hashes the passwords; Flask keeps only the session tokens. Each IP gets 10 sign-in attempts and 5 sign-up or reset requests per 10 minutes.

In Supabase **Authentication → Sign In / Providers → Email**, keep Email enabled. With **Confirm email** on, a new account must click the emailed link before signing in. Allow `http://127.0.0.1:5000/auth/callback` (and your deployed `/auth/callback`) under **URL Configuration** so confirmation and reset links can return to the app. Reset links must be opened in the same browser that asked for them.

## Accounts and admin roles

- **Admin accounts:** set `PPNT_ADMIN_EMAILS` to a comma-separated list of emails. A signed-in account whose confirmed email is on the list can use the admin routes without the token. `PPNT_ADMIN_TOKEN` still works for scripts. Admin writes made with the sign-in cookie must come from this site (the `Origin` header is checked).
- **Reporters:** when a signed-in person submits a pin, the server stores `reporterId` and `reporterEmail` on it. These fields appear only in the admin state, never in `GET /api/state`, and clients cannot set them. The audit log names the account.
- **Confirmations:** a signed-in account can confirm each pin once, from any browser. Anonymous confirmations still use the browser's `clientId`.
- **Require sign-in:** set `PPNT_REQUIRE_LOGIN=1` to refuse reports and confirmations from people who are not signed in (HTTP 401). It is off by default. `GET /api/health` and `GET /auth/me` report it as `loginRequired`; `/auth/me` also returns `isAdmin`.

## API

- `GET /api/health` — server status and whether admin access is configured
- `GET /login` — sign-in page: Google, or email and password (`?mode=signup` to create an account, `?mode=forgot` to reset a password)
- `POST /auth/signup` — create an account with `email`, `password` (8–72 bytes) and optional `name`
- `POST /auth/login` — sign in with `email` and `password`
- `POST /auth/forgot` — email a password-reset link (same answer whether or not the email has an account)
- `GET /reset-password`, `POST /auth/reset-password` — set a new password after opening the reset link
- `GET /auth/me` — current Supabase user, if signed in
- `POST /auth/logout` — clear the current session
- `GET /api/state` — public pins, with internal company references and reporter fields removed
- `PUT /api/state` — save public submissions and allowed community updates; moderation changes require admin access (still supported, but prefer the per-pin routes below)
- `GET /api/admin/state` — moderation queue, internal fields, and audit log (admin)
- `PUT /api/admin/state` — replace the whole dataset (admin)
- `POST /api/admin/reset` — reset the demo dataset and confirmation votes (admin)

### Pins

- `GET /api/pins` — public pins, newest report first. Query: `province`, `status`, `severity`, `q` (searches id, findings and place names), `limit` (1–500, default 100), `offset`. Returns `{total, limit, offset, pins}`.
- `GET /api/pins/<id>` — one public pin
- `POST /api/pins` — a citizen report. Send `findings`, `province`, `district`, `subdistrict`, `village`, `lat`, `lng`, and optionally `severity`, `photoWide`, `photoClose` (JPEG data URLs) and other display fields. The server sets `id` if missing, `status`, `confidence`, `confirmations`, `views` and `lastUpdated`. Returns `201` with the pin, or `202 {id, pending: true}` when the text names a business and an admin must review it first. 10 reports per connection per 10 minutes.
- `PATCH /api/pins/<id>` — admins may change any field except `id`. Others may only send `status: "forwarded"` for a reported pin, or a follow-up `photoWide` with `evidenceHash`.
- `DELETE /api/pins/<id>` — remove a pin (admin)
- `POST /api/pins/<id>/confirm` — "ฉันก็เห็น": once per account, or once per `clientId` for anonymous visitors
- `POST /api/pins/<id>/view` — count a view; returns the new total

### Moderation (admin)

- `GET /api/admin/pending` — reports waiting for review
- `POST /api/admin/pending/<id>/approve` — publish a waiting report
- `DELETE /api/admin/pending/<id>` — reject a waiting report
- `GET /api/admin/audit` — audit log, newest first (`limit`, `offset`)

### Signed-in account

- `GET /api/me` — profile: `id`, `email`, `displayName`, `provider`, `createdAt`, `lastLoginAt`, `isAdmin`, `reportCount`
- `PATCH /api/me` — change `displayName` (up to 100 characters; empty clears it)
- `GET /api/me/reports` — the account's reports, each with `pending: true/false`
- `POST /line/webhook` — LINE Messaging API webhook (see LINE bot below)

Admin access means the `X-Admin-Token` header, or a signed-in account listed in `PPNT_ADMIN_EMAILS`. Errors are JSON: `{"error": "..."}`.

## Storage

SQLite tables: `pins`, `pending_pins`, `audit_log`, `votes`, `users`, `web_sessions` and `meta`. Each change to a pin updates only that row inside a transaction, so two people editing different pins cannot overwrite each other. On first start, a database from an older version (one JSON document in `app_state`) is moved into the new tables automatically; the old row is kept as a backup.

## LINE bot

People can report a problem from LINE. The bot asks one thing at a time: photos (up to 2, JPEG) → location (LINE's location picker) → description → level → confirm. The report goes through the same checks as `POST /api/pins`; reports that name a business wait in the admin queue. Each LINE account can send 5 reports per hour. In the chat, "รายงานของฉัน" lists the account's reports and "ยกเลิก" stops a report halfway.

To connect it:

1. In the LINE Developers Console, create a Messaging API channel for your LINE Official Account.
2. Set `LINE_CHANNEL_SECRET` and `LINE_CHANNEL_ACCESS_TOKEN` (long-lived) in the server environment. Never commit them.
3. Set the webhook URL to `https://<your domain>/line/webhook`, turn on **Use webhook**, and press **Verify**. LINE only calls HTTPS addresses, so the app must be deployed first.
4. In LINE Official Account Manager, turn off auto-reply messages so they do not answer on top of the bot.
5. Optional: set `LINE_NOTIFY_STATUS=1` to push a message to the reporter when an admin changes a report's status. Push messages count against the account's monthly message quota.

The webhook checks every request's `X-Line-Signature` and ignores redelivered events and group chats. A half-finished report expires after 30 minutes. Photos are stored in the database for now, like web reports.

## Run in production

`python app.py` uses Flask's development server; do not expose it to the internet. Use waitress, which is installed with the requirements and runs on Windows and Linux:

```powershell
waitress-serve --listen=0.0.0.0:5000 --threads=8 wsgi:app
```

Run one waitress process (it uses threads). Rate limits are kept in memory, so they reset when the server restarts.

Set these in the server environment:

- `FLASK_SECRET_KEY` — a long random value that stays the same; without it, everyone is signed out on each restart
- `PUBLIC_BASE_URL` — the public `https://` origin. This also turns on secure cookies and HSTS.
- `SUPABASE_ANON_KEY`, and `PPNT_ADMIN_EMAILS` or `PPNT_ADMIN_TOKEN`
- `PPNT_DATABASE` — a path on persistent storage, outside the code folder
- `PPNT_TRUST_PROXY=1` — when a reverse proxy or hosting platform sits in front of the app, so rate limits see real client addresses

Every response carries `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` and `Permissions-Policy` headers, and API responses are not cached. Only the frontend files (`index.html`, `styles.css`, `js/`, `assets/`, `data/seedData.js`) are served; `.env`, the database and source files are not.

## Check the backend

```powershell
python -m unittest discover -s tests -v
```

SQLite and uploaded/local runtime files are excluded from Git. The admin token is never stored in the repository.
