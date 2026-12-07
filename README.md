# ฟังหน่อย (PPNT)

Interactive public dashboard for reporting and tracking suspected e-waste locations in Thailand. The Flask server serves the existing HTML/CSS/JavaScript frontend, provides a JSON API, and stores shared state in SQLite.

## Run locally

Requires Python 3.9 or newer.

```powershell
py -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
$env:PPNT_ADMIN_TOKEN = "choose-a-long-private-token"
python app.py
```

Open <http://127.0.0.1:5000>. The database is created at `data/ppnt.sqlite3` on first run and seeded from `data/seed_pins.json`. Keep the admin token private. Set `PPNT_ADMIN_TOKEN` in the server environment before starting the app; without it, the admin dashboard is locked. The dashboard asks for this token when opened.

Optional internal notes for the 36 seed pins can be kept in `data/private_seed_refs.json` as a JSON object mapping pin IDs to notes. Git ignores this file, and the Flask server merges it into the private admin data. If the file is absent, public reporting still works and those seed-note cells are blank.

To use a different database file, set `PPNT_DATABASE` to its path. Set `PPNT_HOST` and `PPNT_PORT` to change the bind address and port.

## API

- `GET /api/health` — server status and whether admin access is configured
- `GET /api/state` — public pins, with internal company references removed
- `PUT /api/state` — save public submissions and allowed community updates; moderation changes require the admin token in `X-Admin-Token`
- `GET /api/admin/state` — moderation queue, internal fields, and audit log (admin token required)
- `PUT /api/admin/state` — save moderation changes (admin token required)
- `POST /api/admin/reset` — reset the demo dataset and confirmation votes (admin token required)

## Check the backend

```powershell
python -m unittest discover -s tests -v
```

SQLite and uploaded/local runtime files are excluded from Git. The admin token is never stored in the repository.
