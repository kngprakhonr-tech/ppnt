# ฟังหน่อย (PPNT)

Interactive public dashboard for reporting and tracking suspected e-waste locations in Thailand. Flask serves the existing dashboard and JSON API. Firebase Authentication handles Google sign-in/account creation, and Firebase Realtime Database stores shared app state when configured.

## Free setup

The Firebase setup below uses the no-cost Spark plan and does not require a billing account. Authentication supports Google sign-in, and Realtime Database includes 1 GB stored data and 10 GB/month downloaded data on Spark. If a Spark quota is exceeded, Firebase may stop serving that database until its quota resets. See [Firebase Spark plan details](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans) and [Realtime Database quotas](https://firebase.google.com/docs/database/usage/billing).

This app stores evidence photos as compressed data in Realtime Database to avoid Firebase Storage, which currently requires the pay-as-you-go Blaze plan. Keep photos small and monitor database usage. This is a local Flask server; Firebase Spark does not host the Flask process. Do not link a billing account or switch to Blaze for this setup.

### 1. Create and configure Firebase

1. Create a Firebase project and keep it on the **Spark** plan.
2. In **Authentication → Sign-in method**, enable **Google** and save. Firebase creates a user account automatically the first time someone signs in.
3. In **Authentication → Settings → Authorized domains**, make sure `127.0.0.1` is allowed for local sign-in.
4. Add a Web app in Project settings and copy its public web configuration values: API key, auth domain, project ID, and app ID. These are client configuration values, not Admin credentials.
5. In **Realtime Database**, create the default database on the free plan. Copy its exact database URL from the console.
6. Set the Realtime Database Rules in `database.rules.json` so only this Flask server can access the database. The Admin SDK uses the private service-account credential and bypasses these client rules:

   ```json
   {
     "rules": {
       ".read": false,
       ".write": false
     }
   }
   ```

7. In **Project settings → Service accounts**, create a private service-account key for the Admin SDK. Save it locally as `.secrets/firebase-adminsdk.json`. Never commit or share that file.

### 2. Configure and run locally

Requires Python 3.10 or newer.

```powershell
py -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
New-Item -ItemType Directory -Force .secrets
```

Edit `.env` with the values from the Firebase Web app and Realtime Database. Keep the service-account JSON at the path in `GOOGLE_APPLICATION_CREDENTIALS`. Also set new random values for `FLASK_SECRET_KEY` and `PPNT_ADMIN_TOKEN`.

```powershell
python app.py
```

Open <http://127.0.0.1:5000>. Sign-in is at <http://127.0.0.1:5000/login>. The first Firebase-backed API request copies the existing local SQLite app state to Realtime Database only when the Firebase state is empty; if it already contains data, that data is kept. The server then reads and writes app state and confirmation votes in Firebase. Without `FIREBASE_DATABASE_URL`, the app runs in local-demo mode using SQLite and shows that mode at `/api/health`.

## Authentication and administration

- Google sign-in and first-time account creation are handled by Firebase Authentication.
- The browser sends its Firebase ID token to Flask only to create a short-lived, HttpOnly server session cookie. The Admin SDK verifies sign-in and session cookies.
- The dashboard remains public. Existing moderation endpoints still require `PPNT_ADMIN_TOKEN` in the `X-Admin-Token` header; signing in does not make a user an administrator.
- The Google OAuth secret from the earlier Supabase setup was exposed. Treat that old credential as compromised and do not reuse it. Firebase Google sign-in is configured from the Firebase Authentication provider settings.

## API

- `GET /api/health` — status, data-store mode, and whether Firebase web config is present
- `GET /login` — separate Google sign-in/account creation page
- `GET /auth/me` — current Firebase user session, if signed in
- `POST /auth/session` — verify a Firebase ID token and issue the server session cookie
- `POST /auth/logout` — clear the server session cookie
- `GET /api/state` — public pins, with internal company references removed
- `PUT /api/state` — public submissions and allowed community updates; moderation changes require the admin token
- `GET /api/admin/state` — moderation queue, internal fields, and audit log (admin token required)
- `PUT /api/admin/state` — save moderation changes (admin token required)
- `POST /api/admin/reset` — reset the dataset and confirmation votes (admin token required)

## Environment variables

See `.env.example`. `FIREBASE_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_PROJECT_ID`, and `FIREBASE_APP_ID` are public web-app configuration. `FIREBASE_DATABASE_URL` selects Firebase mode. `GOOGLE_APPLICATION_CREDENTIALS` points to the private Admin SDK key and must remain local and untracked. `PPNT_DATABASE` can point to a different SQLite file for local-demo mode.

## Check the backend

```powershell
python -m unittest discover -s tests -v
```

The app currently uses a single local Flask process for writes. SQLite and runtime files are excluded from Git, as are `.env`, `.secrets/`, and Firebase Admin key files.
