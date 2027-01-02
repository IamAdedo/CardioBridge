# CardioBridge

Privacy-first, human-in-the-loop **12-lead ECG triage and consult handoff** for low-resource clinics — built to the requirements in [`docs/prd.md`](docs/prd.md) and aligned with the Nigeria Data Protection Act (NDPA) 2023.

CardioBridge lets a facility clinician photograph or upload an ECG strip, **redact patient identifiers on-device**, run a **quality-gated triage pipeline**, verify or override every automated finding, and share a **signed-off consult PDF or expiring read-only link** with a remote cardiologist.

> Clinical decision support only. CardioBridge is not an autonomous diagnostic device and every automated result requires clinician sign-off.

![CardioBridge clinician dashboard showing the case queue, triage tiers, quality status, and privacy boundary](docs/screenshots/home.png)

*Clinician dashboard — de-identified case queue with quality status, triage tier, and sign-off state.*

---

## Core invariants (enforced in code and tests)

| # | Invariant | Where it is enforced |
|---|-----------|----------------------|
| 1 | **Privacy Gate** — unredacted metadata (EXIF/XMP/text/tIME), missing attestation, or an invalid/stale HMAC proof is rejected *before* any pixel decoding. | `services/inference/app/security.py`, `apps/web/src/lib/privacy-server.ts`, `apps/web/src/app/api/cases/route.ts` |
| 2 | **Quality Gate** — strips failing blocking checks (blur, glare, grid contrast, clipping) never receive `Routine Review`; automated measurements are withheld and recapture prompts returned instead. | `services/inference/app/quality.py`, `triage.py`, `pipeline.py` |
| 3 | **Handoff links** — links past `expires_at`, revoked, or for unsigned cases return `404`/`410` with **zero image bytes**; the guard runs before any storage read and access is touched atomically. | `apps/web/src/lib/handoff.ts`, `apps/web/src/app/handoff/[token]/route.ts`, `.../image/route.ts` |

Additional guarantees:

- **On-device redaction** — raw photos, PDF pages (first page rendered locally via `pdfjs-dist`), EXIF/GPS, original file names never leave the browser. A fresh `<canvas>` export re-encodes to WebP/PNG under **1.2 MB** with metadata stripped by construction.
- **Encrypted at rest** — redacted images are stored as AES-256-GCM ciphertext behind `apps/web/src/lib/storage.ts` (filesystem volume by default, or `STORAGE_BACKEND=postgres` / `case_images` for serverless hosts); a database row only stores the storage path.
- **Immutable, de-identified audit trail** — sign-off writes per-field `override_events` (Confirm / Adjust / Reject with AI value, clinician value, and reason) plus an append-only `audit_logs` table. SQL triggers reject any `UPDATE`/`DELETE`. Audit history survives retention purges because `case_id` is intentionally not a foreign key.
- **Expiring links** — tokens are 256-bit random, returned once, and only their SHA-256 hash is stored. Default TTL **24 h**, configurable 1–168 h, revocable immediately.
- **Retention purge** — expired cases (and their encrypted image payloads, whether filesystem or Postgres-backed) are deleted while logging `case_purged` in the audit trail (default 30 days), along with expired sessions, MFA challenges, and rate-limit buckets. Scheduled automatically via Vercel Cron on Vercel, the Docker entrypoint loop in Compose, or the in-process scheduler on self-hosted Node servers; can also be run manually with `db:purge` or the protected `/api/internal/purge` endpoint.
- **Facility audit trail** — administrators can open **Audit trail** (`/admin/audit`) to review a read-only, facility-scoped, keyset-paginated feed of immutable events (captures, sign-offs, handoff access, PDF exports, sign-ins, MFA, password/session changes, admin account actions, retention purges) with an event-type filter and expandable de-identified metadata. The currently filtered feed can be exported as RFC 4180 CSV (up to 5,000 newest matching rows, formula-injection-safe, with an `audit_exported` audit event recorded). Non-admins receive `403`; unauthenticated global events not attributable to a facility are never exposed.
- **Case activity timeline** — every case workspace includes a **Case activity** panel showing that case's immutable, de-identified audit trail (capture, sign-off, PDF exports, handoff link creation/revocation, and public handoff views/image access) with expandable metadata and pagination. Access is facility-scoped to the case, and the API returns `404` for unknown or other-facility cases.
- **Account security** — signed-in clinicians can change their own password from **Security** (requires the current password, enforces the 12-character minimum, keeps the current session signed in, and revokes all other sessions and pending MFA challenges). **Active sessions** on the same page lists every signed-in session (created/expiry time, current device marked), allows signing out one session or all other sessions immediately, and audits `session_revoked` / `sessions_revoked` without logging tokens. Optional TOTP two-factor authentication is available per account (enroll from **Security**): TOTP secrets are encrypted at rest with `STORAGE_ENCRYPTION_KEY`, recovery codes are stored as SHA-256 hashes and single-use, sign-in challenges are short-lived hashed tokens, and accepted time-steps are tracked to block code replay. Password changes and MFA enrollment, challenge, failure, verification, recovery-code regeneration, and disable events are audited without ever logging passwords or secrets.

---

## Architecture

```
┌──────────────────────────── Browser (PWA) ────────────────────────────┐
│ Next.js App Router · Canvas redaction/deskew/compression · pdfjs       │
│  • capture / redact / attest  →  POST /api/cases (redacted PNG/WebP)   │
│  • review workspace: confirm / adjust / reject every field, sign-off   │
└───────────────────────────────┬───────────────────────────────────────┘
                                │ HMAC-SHA256(secret, sha256(bytes):confirmedAt)
                                ▼
                 ┌──────────── Next.js server ─────────────┐
                 │ Gateway: attestation + TTL + size checks │
                 │ Auth (scrypt + hashed session cookies)  │
                 │ Review API · PDF (pdf-lib) · Handoff     │
                 │ AES-256-GCM encrypted file storage       │
                 └───────┬──────────────────────┬──────────┘
                         │                      │
                         ▼                      ▼
              ┌────────────────────┐   ┌──────────────────────┐
              │ FastAPI inference  │   │ PostgreSQL 16 / Neon │
              │ Privacy Gate       │   │ users, sessions,     │
              │ Quality Gate       │   │ cases, overrides,    │
              │ ECG measurements   │   │ handoff_links, audit │
              │ Triage rules       │   └──────────────────────┘
              └────────────────────┘
```

The same Next.js server also renders the public read-only handoff page (`/handoff/[token]`) as a route handler so expired/revoked links return true HTTP `410`/`404` responses.

### Stack

- **Web / PWA:** Next.js 16 (App Router, TypeScript), React 19, Tailwind CSS 4, `pdf-lib`, `pdfjs-dist`, `sharp`, `pg`, `lucide-react`, `vitest`
- **Inference worker:** FastAPI (Python 3.12), NumPy, Pillow
- **Database:** PostgreSQL 16+, plain SQL migrations compatible with Neon managed Postgres
- **Packaging:** Docker Compose (`db` + `inference` + `web`)

### Repository layout

```
apps/web/                 Next.js app (UI, API routes, public handoff, storage, PDF)
services/inference/       FastAPI inference worker + pytest suite
db/migrations/            SQL migrations (0001_init.sql, 0002_mfa.sql, 0003_rate_limits.sql, 0004_case_images.sql)
fixtures/                 Synthetic ECG fixtures (normal, AF, STEMI, quality failures, EXIF examples)
docs/prd.md               Product requirements
docs/operations.md        Operations runbook: retention purge + Vercel Cron setup/verification
docker-compose.yml        Postgres + inference + web stack
.env.example              Configuration template (copy to .env)
```

---

## Quick start

### Option A — Docker Compose (recommended)

Prerequisites: Docker Engine with Compose v2.

```bash
cp .env.example .env
# Set a 32-byte encryption key (required):
#   openssl rand -base64 32
#   -> STORAGE_ENCRYPTION_KEY=... in .env
# (optional) change INFERENCE_SHARED_SECRET for shared deployments
docker compose up --build
```

The `web` entrypoint applies migrations, seeds the demo clinician automatically when `SEED_DEMO_CLINICIAN=true` (default), and runs the retention purge at boot and then every `PURGE_INTERVAL_SECONDS` (default 24 h; set `0` to disable). The same retention logic supports both `STORAGE_BACKEND=filesystem` and `STORAGE_BACKEND=postgres`, and works when the stack is shared across a LAN (`WEB_PORT=3000` bound to the host).

- App: <http://localhost:3000>
- Demo clinician: `doctor@cardiobridge.local` / `demo1234` (facility `PHC-LAG-001`)
- The inference worker and Postgres are not meant to be internet-facing. Postgres is exposed on `localhost:5432` for convenience; remove the `ports` mapping in production.

Run a retention purge at any time (schedule it with cron / a platform scheduler):

```bash
docker compose exec web node /app/scripts/purge-expired.mjs
```

### Option B — Local development

Prerequisites: Node.js 24+, Python 3.12+, and a PostgreSQL 16 instance (Docker is fine: `docker run --name cb-pg -e POSTGRES_USER=cardiobridge -e POSTGRES_PASSWORD=cardiobridge -e POSTGRES_DB=cardiobridge -p 5432:5432 -d postgres:16-alpine`).

```bash
# 1. Configure
cp .env.example .env            # set STORAGE_ENCRYPTION_KEY; defaults match the Postgres above

# 2. Database
npm run db:setup
npm run db:seed

# 3. Inference worker (terminal 1)
cd services/inference
python -m venv .venv
.venv/Scripts/python -m pip install -r requirements-dev.txt   # POSIX: .venv/bin/python
.venv/Scripts/python -m uvicorn app.main:app --port 8000

# 4. Web app (terminal 2)
cd apps/web
npm install
npm run dev                      # http://localhost:3000
```

> The root `.env` is the single local configuration file. It is loaded by `apps/web/next.config.ts` and by the `db:*` scripts; real process environment variables always take precedence.

### Option C — Neon managed Postgres

1. Create a Neon project/database.
2. Put the **pooled** connection string in `DATABASE_URL` and the **direct** connection string in `DATABASE_URL_DIRECT` in `.env`, both ending in `?uselibpqcompat=true&sslmode=require` (the `uselibpqcompat` flag silences `pg`'s SSL-mode compatibility warning while still enforcing TLS).
3. Set `DATABASE_SSL` to empty (auto-detect) or `true`. Leave `db:setup`/`db:seed` running with `DATABASE_URL_DIRECT`.
4. Run `npm run db:setup && npm run db:seed` (or `node apps/web/scripts/db-setup.mjs` from the repo root after configuring env). The SQL is plain PostgreSQL and uses only `pgcrypto` for `gen_random_uuid()`.

To run local dev scripts/server against Neon while keeping local Docker Postgres in the root `.env`, put the Neon URLs in `apps/web/.env.local`; it overrides the root `.env` for both the Next server and `db:*` scripts. Remove that file to revert.

Deploy the web app to any Node host (or the provided Docker image) with the same variables. Set `NEXT_PUBLIC_APP_URL` to the public HTTPS origin so session cookies are marked `Secure`, and make sure `INFERENCE_URL` points to a reachable inference worker with the same `INFERENCE_SHARED_SECRET`.

---

## Configuration

All variables live in `.env` (see `.env.example`):

| Variable | Default | Purpose |
|----------|---------|---------|
| `DATABASE_URL` | local Postgres URL | Runtime pooled connection string (Neon pooled URL in production) |
| `DATABASE_URL_DIRECT` | falls back to `DATABASE_URL` | Migration/seed connection (Neon direct URL) |
| `DATABASE_SSL` | auto | `false` for local Postgres, `true`/empty to auto-enable TLS for Neon |
| `STORAGE_BACKEND` | `filesystem` | `filesystem` stores encrypted files under `STORAGE_DIR`; `postgres` stores AES-256-GCM ciphertext in `case_images` (recommended for serverless hosts such as Vercel) |
| `STORAGE_DIR` | `./.data/storage` (relative to `apps/web`) | Where encrypted redacted images are stored when `STORAGE_BACKEND=filesystem` (use `/data/storage` in Docker) |
| `STORAGE_ENCRYPTION_KEY` | none (dev fallback only) | 32-byte AES-256-GCM key, base64 or 64-char hex — **required in production**; encrypts case images and TOTP secrets |
| `STORAGE_ENCRYPTION_KEY_PREVIOUS` | none | Old key accepted for decryption only during rotation; remove after `db:rotate-storage-key` succeeds |
| `INFERENCE_URL` | `http://localhost:8000` | Inference worker base URL |
| `INFERENCE_SHARED_SECRET` | dev placeholder | HMAC secret shared by web gateway and inference worker |
| `INFERENCE_MODE` | `auto` | `auto` = real image analysis; `mock` = deterministic mock adapter for demos/TDD |
| `INFERENCE_TIMEOUT_MS` | `12000` | Gateway timeout for inference calls (target p95 < 8 s) |
| `SESSION_TTL_DAYS` | `7` | Clinician session lifetime |
| `MFA_CHALLENGE_TTL_SECONDS` | `300` | Lifetime of the challenge token issued between password and TOTP verification (minimum 60) |
| `HANDOFF_TTL_HOURS` | `24` | Default handoff-link lifetime |
| `RETENTION_DAYS` | `30` | Retention window used by `db:purge`, the Docker entrypoint loop, the in-process scheduler, and `/api/internal/purge` |
| `PURGE_INTERVAL_SECONDS` | `86400` | Retention purge cadence (seconds) for the Docker entrypoint loop and self-hosted Node scheduler; `0` disables both |
| `PURGE_SCHEDULER` | `auto` | `auto` = in-process scheduler on self-hosted Node (skipped on Vercel and when the Docker entrypoint sets `entrypoint`); `off` = disable and use external cron; `entrypoint` = Docker entrypoint owns the loop |
| `CRON_SECRET` | none | Bearer secret required by `GET/POST /api/internal/purge`; Vercel Cron sends it automatically as `Authorization: Bearer <CRON_SECRET>` when configured |
| `LOGIN_RATE_LIMIT_WINDOW_SECONDS` | `300` | Failed sign-in window for brute-force protection (password, second factor, and MFA management) |
| `LOGIN_RATE_LIMIT_ACCOUNT_MAX` | `8` | Failed attempts per account per window before `429` |
| `LOGIN_RATE_LIMIT_IP_MAX` | `20` | Failed attempts per client IP per window before `429` |
| `NEXT_PUBLIC_APP_URL` | `http://localhost:3000` | Public origin used for generated handoff URLs and cookie security; update to your custom HTTPS origin and redeploy when it changes |
| `COOKIE_SECURE` | auto from `NEXT_PUBLIC_APP_URL` | Forces `Secure` session cookies on/off; leave auto for HTTPS origins |
| `SEED_CLINICIAN_*`, `SEED_FACILITY_CODE` | demo values | Demo clinician seeded by `db:seed` |
| `SEED_DEMO_CLINICIAN` | `false` (compose: `true`) | Whether the web container seeds the demo clinician at boot |

---

## Key and secret management

Generate new values locally and write them straight into your secret store (`.env`, Docker secrets, or the Vercel project environment variables). Do not commit them or paste them into chat/logs.

```bash
# Storage encryption key: 32 random bytes, base64 (stored as 32-byte AES-256 key)
openssl rand -base64 32

# Inference shared secret and CRON_SECRET: 32 random bytes, hex
openssl rand -hex 32
```

Node equivalents:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

### `INFERENCE_SHARED_SECRET` (web gateway + inference worker)

Both services must use the same value or uploads will fail the Privacy Gate proof check.

1. Generate a new hex secret.
2. Update it on the web deployment and the inference worker deployment:
   - **Vercel:** update `INFERENCE_SHARED_SECRET` on both the web project (`cardiobridge`) and inference project (`cardiobridge-inference`) for Production (and Preview if used), then redeploy both projects.
   - **Docker / local server:** update `INFERENCE_SHARED_SECRET` in `.env`, then `docker compose up -d --force-recreate web inference` (or restart both processes so they reload `.env`).
3. Verify with a test capture/triage upload or `GET https://<inference-host>/health`. Existing cases and handoff links are unaffected.

### `STORAGE_ENCRYPTION_KEY` (encrypted case images and TOTP secrets)

This key encrypts redacted ECG payloads (`case_images` rows or files under `STORAGE_DIR`) and MFA secrets (`user_mfa.secret_ciphertext`). Rotate it with the previous-key fallback so data remains readable during the change:

1. Generate a new base64 key.
2. On all web instances, set `STORAGE_ENCRYPTION_KEY` to the **new** key and `STORAGE_ENCRYPTION_KEY_PREVIOUS` to the **old** key, then redeploy/restart. New writes use the new key; reads accept either key.
   - **Vercel:** update both variables on the web project, then redeploy.
   - **Docker / local server:** update `.env` (`STORAGE_ENCRYPTION_KEY_PREVIOUS` is passed through by `docker-compose.yml`), then recreate/restart the web service.
3. Re-encrypt existing data to the new key (idempotent; prints counts only; exits non-zero if anything fails):
   - **Local / self-hosted Node:** `npm --prefix apps/web run db:rotate-storage-key`
   - **Docker Compose:** `docker compose exec web node /app/scripts/rotate-storage-key.mjs`
   - **Vercel / Neon:** run the script from a trusted machine with the production `DATABASE_URL_DIRECT`, `STORAGE_ENCRYPTION_KEY` (new), and `STORAGE_ENCRYPTION_KEY_PREVIOUS` (old) in the process environment (and `DATABASE_SSL=true` or empty for Neon). For `STORAGE_BACKEND=postgres`, case images and MFA secrets live in Postgres; the script also re-encrypts any `.enc` files under `STORAGE_DIR` if present.
4. Once the script reports no failures, remove `STORAGE_ENCRYPTION_KEY_PREVIOUS` and redeploy/restart.
5. Verify an existing case image/PDF still renders and an MFA-enabled account can still complete sign-in.

If you change `STORAGE_ENCRYPTION_KEY` without step 2's previous key or step 3's re-encryption, existing case images cannot be decrypted and MFA secrets cannot be read; there is no recovery without the old key. Never lose the current key unless you have rotated and verified first.

### `CRON_SECRET` (retention purge endpoint)

1. Generate a new hex secret.
2. Update `CRON_SECRET` on the web deployment/environment; Docker and local servers only need it if you call `/api/internal/purge` directly (the Docker entrypoint and in-process scheduler do not use it).
3. Redeploy/restart the web app. Vercel Cron sends the configured value automatically as `Authorization: Bearer <CRON_SECRET>` on each scheduled call. Update any external manual callers to the new secret.

---

## Clinician account management

There are two ways to manage accounts: an **in-app facility admin console** for day-to-day account management, and the **CLI** for bootstrapping the first administrator and break-glass recovery.

### In-app facility admin console

1. Bootstrap an administrator once with the CLI (see below), e.g. `create --role admin`.
2. Sign in as that administrator and open **Clinicians** in the sidebar (`/admin/clinicians`).
3. From there an administrator can, scoped to their own facility:
   - create a clinician account with a temporary password (generate/copy in the form; the password is submitted over HTTPS, stored only as a scrypt hash, and never returned by the API),
   - set a temporary password (revokes that clinician's sessions and pending MFA challenges; also re-enables a disabled account),
   - reset a lost authenticator (removes TOTP enrollment, recovery codes, challenges, and sessions),
   - disable an account (replaces the password with a non-matching marker and revokes sessions/challenges).
4. Admins cannot change their own account from this page — use **Security** (`/security`) to change your own password or manage MFA, or use the CLI. Every admin action is recorded in `audit_logs` (`clinician_created`, `clinician_password_reset`, `clinician_mfa_reset`, `clinician_disabled`). Non-admin users do not see **Clinicians** and receive `403` from the admin API.
5. Open **Audit trail** (`/admin/audit`) to review immutable facility events. The feed is scoped to the administrator's facility, supports an event-type filter, expands de-identified metadata, and loads older events in pages with a keyset cursor. Use **Export CSV** to download the currently filtered feed (capped at the 5,000 newest matching rows). Non-admin users receive `403` from the audit and export APIs.

### CLI (bootstrap / break-glass)

Use the CLI to create real clinician accounts, change passwords, disable accounts (the seeded demo account, a departed clinician, or a compromised account), or reset a lost authenticator. It connects using `DATABASE_URL_DIRECT` (falls back to `DATABASE_URL`) and never accepts passwords as command-line arguments — pass them via the `CLINICIAN_PASSWORD` environment variable or piped stdin, and never echo the value.

```bash
# List accounts (email, name, role, facility, MFA status, disabled)
npm --prefix apps/web run db:clinician -- list

# Create a clinician (password read from CLINICIAN_PASSWORD or stdin; minimum 12 chars)
read -s -p "New password: " CLINICIAN_PASSWORD; echo
export CLINICIAN_PASSWORD
npm --prefix apps/web run db:clinician -- create \
  --email doctor@clinic.org --name "Dr. Amaka Eze" \
  --role consultant_cardiologist --facility PHC-LAG-001
unset CLINICIAN_PASSWORD

# Replace a password (revokes that account's sessions and pending MFA challenges)
read -s -p "New password: " CLINICIAN_PASSWORD; echo
printf '%s' "$CLINICIAN_PASSWORD" | npm --prefix apps/web run db:clinician -- set-password --email doctor@clinic.org
unset CLINICIAN_PASSWORD

# Disable an account (replaces the password with a non-matching marker and revokes active sessions/challenges)
npm --prefix apps/web run db:clinician -- disable --email doctor@cardiobridge.local

# Remove MFA enrollment and challenges (e.g. lost authenticator)
npm --prefix apps/web run db:clinician -- reset-mfa --email doctor@clinic.org
```

Valid roles: `junior_doctor`, `ecg_technologist`, `nurse`, `consultant_cardiologist`, `admin`.

- **Docker Compose:** `docker compose exec web node /app/scripts/manage-clinician.mjs list` (same flags; the image includes the script).
- **Vercel / Neon production:** run from a trusted machine with the Neon direct connection string in the process environment (never paste it into shell history on a shared host):
  ```bash
  DATABASE_URL_DIRECT='postgres://...neon.tech/neondb?sslmode=require' DATABASE_SSL=true \
    npm --prefix apps/web run db:clinician -- list
  ```
  To provision the first production clinician and close the public demo login, run `create` for the real account (saving its password in your password manager), verify sign-in, then run `disable --email doctor@cardiobridge.local`. `SEED_DEMO_CLINICIAN=false` (Compose defaults to `true`) prevents the container entrypoint from re-seeding the demo account on restart.
- CLI account changes are not written to `audit_logs` (the in-app admin console does write audit events); use `list` and your password manager/secret store as the source of truth for break-glass operations.

---

## Retention purge scheduling

> **Full runbook:** [`docs/operations.md`](docs/operations.md) documents exactly what the purge deletes and preserves, every trigger mode, Vercel Cron activation/verification/logs, plan limits, secret rotation, and external cron/systemd/Task Scheduler examples.

Retention removes cases past `expires_at` or older than `RETENTION_DAYS` (default 30) plus their encrypted payloads, logs `case_purged` to the immutable audit trail, and deletes expired sessions, MFA challenges, and rate-limit buckets. `audit_logs` and `override_events` are never deleted.

| Deployment | How purging runs | Configuration |
|------------|------------------|---------------|
| **Vercel** | Daily Vercel Cron invokes `GET /api/internal/purge` using `apps/web/vercel.json` (`0 3 * * *`, UTC). | Set `CRON_SECRET` on the web project. For a different cadence edit `apps/web/vercel.json` (respect your Vercel plan's cron limits). |
| **Docker Compose / Docker host** | `apps/web/docker-entrypoint.sh` runs the purge at container boot and then every `PURGE_INTERVAL_SECONDS` (default `86400`), then starts the web server. This also covers a Docker stack shared over a LAN. | `PURGE_INTERVAL_SECONDS=86400` (set `0` to disable), `RETENTION_DAYS`, and any storage backend (`filesystem` or `postgres`). Entrypoint sets `PURGE_SCHEDULER=entrypoint` so the Next.js scheduler does not duplicate it. |
| **Self-hosted Node / local LAN server** (`npm start`) | Next.js instrumentation starts an in-process scheduler at boot and every `PURGE_INTERVAL_SECONDS` when `PURGE_SCHEDULER=auto` (default) and not on Vercel. | `PURGE_SCHEDULER=auto` (or `off` to use external cron), `PURGE_INTERVAL_SECONDS`, `RETENTION_DAYS`. |
| **External cron / systemd / Task Scheduler** | Set `PURGE_SCHEDULER=off` and run the CLI or the protected HTTP endpoint on your schedule. | `npm --prefix apps/web run db:purge`, `docker compose exec web node /app/scripts/purge-expired.mjs`, or `curl` with `Authorization: Bearer $CRON_SECRET`. |

Manual/HTTP purge examples:

```bash
# Local/self-hosted CLI (loads .env)
npm --prefix apps/web run db:purge

# Docker Compose
docker compose exec web node /app/scripts/purge-expired.mjs

# HTTP endpoint (same handler used by Vercel Cron); works on any deployment with CRON_SECRET set
curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://cardiobridge.vercel.app/api/internal/purge
```

Example external crontab for a bare-metal/LAN server (with `PURGE_SCHEDULER=off`):

```cron
0 3 * * * cd /opt/CardioBridge && npm --prefix apps/web run db:purge >> /var/log/cardiobridge-purge.log 2>&1
```

On a LAN-hosted server without Docker, set `NEXT_PUBLIC_APP_URL=http://<lan-ip>:3000` (and `COOKIE_SECURE=false` if served over plain HTTP) so generated handoff links resolve for other devices on the network, and restart the app after changes.

### Vercel Cron quick reference

For this deployment (`cardiobridge`, root directory `apps/web`, schedule `0 3 * * *` UTC):

```bash
# Confirm the cron is registered on the deployed production project
vercel crons list --project cardiobridge --scope iamadedo

# Trigger the purge immediately (Windows Git Bash needs MSYS_NO_PATHCONV=1)
MSYS_NO_PATHCONV=1 vercel crons run /api/internal/purge --project cardiobridge --scope iamadedo
```

- Dashboard: project **cardiobridge** → **Observability** → **Schedules** → **Cron Jobs** tab → **View Logs**.
- Requires `CRON_SECRET` in the Production environment and a production deployment created **after** setting it (Vercel sends `Authorization: Bearer <CRON_SECRET>` automatically).
- Hobby plan allows once-per-day schedules and may invoke any time within the scheduled hour; Vercel does not retry failed runs, and the purge is idempotent. See [`docs/operations.md`](docs/operations.md) for changing the schedule, disabling it, rotating the secret, and the legacy Cron Jobs → Schedules note.

---

## Using the app

1. **Sign in** at `/login` (demo credentials above). After signing in, open **Security** to change your own password, review or sign out active sessions, and optionally enroll TOTP two-factor authentication with an authenticator app; subsequent sign-ins require the 6-digit code or a recovery code.
2. **Capture & redact** at `/capture`:
   - Take a photo, upload JPEG/PNG/WebP/PDF, or load one of the synthetic sample strips (`Normal sinus`, `AF irregular`, `ST elevation`, `Clipped artifact`).
   - Optionally open **Deskew, rotate & crop** to drag the four page-corner handles and/or rotate ±12°; apply framing.
   - The top header strip and narrow footer strip are pre-blackened. Drag anywhere on the image to add more black boxes, or remove regions individually.
   - Tick the redaction attestation. **Run quality-gated triage** burns the boxes into a fresh canvas, re-encodes WebP/PNG under 1.2 MB, and uploads the redacted image for quality-gated triage.
3. **Review & sign off** at `/cases/[id]`:
   - Inspect the quality audit (blocking failures show recapture prompts; warnings prevent Routine Review and add a quality caveat).
   - For every interval choose **Confirm**, **Adjust** (value + mandatory reason), or **Reject** (mandatory reason → "Not reported").
   - Confirm or override the triage tier (override requires a reason). Confirm or dismiss each triage flag (dismissal requires a reason).
   - Add clinician notes, tick the attestation, and **Sign off & lock case**. Sign-off is atomic and immutable; all decisions are written to `override_events` and `audit_logs`.
4. **Hand off** (unlocked only after sign-off):
   - **Download consult PDF** — A4 report with redacted ECG, verified intervals, AI vs clinician values, triage rationale, flags, guideline notes, quality notes, attestation, and disclaimer.
   - **Create expiring link** — choose 1–72 h (default 24 h), copy the one-time URL, and share it. Links can be revoked instantly. Expired/revoked links return `410 Gone`; unknown tokens return `404`; neither leaks image bytes or case data.

Seed/demo strips are synthetic waveforms generated for this project and contain no real patient data. The `fixtures/exif_metadata.*` files exist to prove the Privacy Gate rejects metadata-bearing uploads.

---

## Testing

```bash
# Everything
npm test

# Web unit tests (cross-language HMAC vector, Invariant 3 handoff guard,
# verification rules, geometry/homography, handoff rendering/escaping, PDF smoke)
npm run test:web

# Inference tests (Invariant 1 Privacy Gate, Invariant 2 Quality Gate, triage rules)
npm run test:inference
```

- Web: **132 tests** across 16 files (`apps/web/tests/`). Includes brute-force window/store tests (`rate-limit.test.ts`, `rate-limit-store.test.ts`), Postgres encrypted storage + key-rotation tests (`storage.test.ts`), retention purge/auth tests (`retention.test.ts`), health-check tests (`health.test.ts`), clinician admin validation/service tests (`clinician-admin.test.ts`), self-service password-change validation/revocation/audit tests (`account.test.ts`), active-session listing/revocation/audit tests (`sessions.test.ts`), admin facility and per-case audit-trail query validation/scoping/pagination plus CSV export escaping tests (`audit.test.ts`), and TOTP/RFC 6238/recovery-code/secret-encryption tests (`mfa.test.ts`).
- Inference: **66 tests** (`services/inference/tests/`).

Redaction-aware inference: the client burns black redaction bars into the image before upload. The quality gate and ECG trace extractor explicitly mask those thick solid-black blocks, so headers/footers do not trigger a false border-clipping failure, skew the blur/glare metrics, or get mistaken for the rhythm strip. Thin waveform lines touching the edge still fail clipping (`test_client_redaction_boxes_do_not_trigger_false_border_clipping`, `test_redaction_boxes_do_not_mask_real_border_clipping`, `test_thin_black_border_line_still_counts_as_clipping`).

Real-browser smoke test (Playwright driving installed Chrome — no browser download):

```bash
# Requires the seeded web app on :3000 and inference worker on :8000
npm run test:browser
```

Covers **47 checks** through the browser UI: login, capture/redaction/attestation gating, quality-gated upload, review + sign-off lock, PDF download, active/revoked/unknown handoff access (410/404 with zero image bytes), case activity timeline (case-scoped events and public handoff attribution), AF override flow (adjust HR, dismiss flag, override tier), quality-failure recapture UI, and the case worklist. Artifacts land in `apps/web/.data/browser/`. Override `BROWSER_TEST_BASE_URL`, `SEED_CLINICIAN_*`, or `PLAYWRIGHT_CHANNEL` via env if needed; set `PLAYWRIGHT_CHANNEL=bundled` to use Playwright's downloaded Chromium instead of system Chrome.

MFA & account-security browser smoke (creates a temporary clinician in the configured database, drives the Security page and login challenge, then removes the user):

```bash
npm run test:mfa
```

Covers **58 checks**: TOTP enrollment, recovery-code issuance, password step pausing for MFA, bad-code rejection, TOTP login, replay rejection, recovery-code login, code-count decrement, recovery-code regeneration, disable with password + code, password-only login after disable, active-session listing and current-session flag, signing out one session or all other sessions from **Security**, self-service password change (mismatch and wrong-current validation, other-session revocation, current session retained, old password rejected, new password login), admin **Audit trail** page access/filter/metadata details, filtered CSV export download and `audit_exported` event, non-admin API/export denial, audits, row cleanup, and shared Postgres rate-limit buckets (8 failures -> `429` + `Retry-After`, persisted counters, concurrent atomic increments). Override `BROWSER_TEST_BASE_URL`, `DATABASE_URL`, or `PLAYWRIGHT_CHANNEL` via env.

CI (`.github/workflows/ci.yml`) runs four jobs on push/PR: inference pytest; web Vitest + typecheck + production build + Postgres migration/seed; the real-browser E2E against a bare Postgres + inference + web stack; and the Docker Compose stack built from the production images, asserting entrypoint migrations (`0001`–`0004`)/seed/purge output before the same 47-check browser smoke and 58-check account-security smoke run against port 3000 (all with bundled Chromium).

Verified against Neon managed Postgres (PG 17, eu-central-1): migrations + seed via direct URL, runtime via pooled URL with TLS, all unit suites and the browser smoke flow green. Docker Compose (Postgres 16 + inference + standalone web image, entrypoint migrations/seed/retention purge) also builds and passes the full 47-check browser smoke locally and in CI.

Type-check and production build:

```bash
npm --prefix apps/web run typecheck
npm run build
```

---

## API overview

| Method & path | Auth | Purpose |
|---------------|------|---------|
| `POST /api/auth/login` | public | Credential login (scrypt verify). Without MFA enabled, sets `HttpOnly`, `SameSite=Lax` `cb_session` cookie (SHA-256 hash stored in `sessions`). With MFA enabled, returns `{ mfa_required: true, challenge_token, expires_in }` and no session cookie. Failed attempts are rate-limited per account and IP; over-limit returns `429` with `Retry-After` and an immutable `login_rate_limited` audit event |
| `POST /api/auth/password` | session | Self-service password change: verifies the current password, enforces the 12–256 char policy, updates the scrypt hash, revokes all other sessions and pending MFA challenges while keeping the current session, rate-limits failures, and audits `password_changed`/`password_change_failed` without logging passwords |
| `GET /api/auth/sessions` | session | Lists the signed-in user's active sessions with creation/expiry times and a `current` flag |
| `POST /api/auth/sessions/revoke-others` | session | Revokes every other active session for the user, keeps the current session, and audits `sessions_revoked` |
| `DELETE /api/auth/sessions/[id]` | session | Revokes one owned non-current session and audits `session_revoked`; refuses the current session (`400`) and unknown/foreign IDs (`404`) |
| `POST /api/auth/mfa/verify` | challenge token | Verifies a TOTP or recovery code for a pending challenge, consumes it once, and creates the session. Rejects replayed TOTP steps (`code_replayed`), caps attempts per challenge, and rate-limits failures |
| `GET /api/auth/mfa` | session | MFA status (`enabled`, `pending`, `backupCodesRemaining`, `confirmedAt`) |
| `POST /api/auth/mfa/setup` | session | Re-authenticates with password and returns a fresh TOTP secret + `otpauth://` URI for enrollment |
| `POST /api/auth/mfa/enable` | session | Confirms a TOTP code, enables MFA, and returns 10 one-time recovery codes |
| `POST /api/auth/mfa/backup-codes` | session | Re-authenticates with password + code and replaces all recovery codes |
| `POST /api/auth/mfa/disable` | session | Re-authenticates with password + code and removes MFA enrollment |
| `POST /api/auth/logout` | session | Revokes current session |
| `GET /api/me` | session | Current clinician |
| `GET /api/cases` | session | Facility case summaries |
| `POST /api/cases` | session | Multipart upload (`image`, `redaction_attestation=true`, `redaction_confirmed_at`, optional `client_processing_ms`). Validates attestation/TTL/size/MIME, computes HMAC proof, calls inference, stores AES-256-GCM encrypted file + case row + audit log |
| `GET /api/cases/[id]` | session | Full case row (facility-scoped) |
| `GET /api/cases/[id]/activity` | session | Facility-scoped immutable case activity feed; supports optional `event_type`, `before` keyset cursor, and `limit` (1–200, default 50); returns `{ case_id, events, next_before }`; `404` for unknown or other-facility cases |
| `GET /api/cases/[id]/image` | session | Decrypted redacted image bytes |
| `POST /api/cases/[id]/verify` | session | Validates every decision + attestation, signs off atomically, writes `override_events` and audit log; rejects double sign-off with `409` |
| `GET /api/cases/[id]/pdf` | session | Signed-off consult PDF |
| `GET/POST /api/cases/[id]/handoff` | session | List links / create a link (signed-off cases only) |
| `POST /api/cases/[id]/handoff/[linkId]/revoke` | session | Revoke a link |
| `GET /handoff/[token]` | public token | Read-only consult page; `404`/`410` when inactive |
| `GET /handoff/[token]/image` | public token | Redacted ECG bytes; `404`/`410` plain-text denial before any storage read |
| `GET/POST /api/internal/purge` | `Authorization: Bearer <CRON_SECRET>` | Runs the retention purge (used by Vercel Cron; returns counts as JSON, `503` if unconfigured, `401` on bad auth) |
| `GET /api/health` | public (safe metadata only) | Web readiness check: database connectivity, valid storage encryption key, and configured inference secret. Returns `200` when all pass, `503` with `status: "degraded"` otherwise; never exposes values. Used by the Docker `HEALTHCHECK` |
| `GET/POST /api/admin/clinicians` | admin session | List / create clinician accounts at the admin's facility |
| `PATCH /api/admin/clinicians/[id]` | admin session | Facility-scoped account action (`disable`, `reset_mfa`, or `set_password`); self-actions rejected; audits every change |
| `GET /api/admin/audit` | admin session | Facility-scoped immutable audit feed; supports `event_type`, `before` keyset cursor, and `limit` (1–200, default 50); returns `{ facility_code, events, next_before }` |
| `GET /api/admin/audit/export` | admin session | Downloads the facility audit feed as `text/csv` (optionally filtered by `event_type`), newest first, capped at 5,000 rows (`X-Audit-Export-Truncated`), with CSV formula-injection protection; records `audit_exported` |
| `GET /health` (inference) | internal | Worker health |

Inference endpoint: `POST /v1/triage` (multipart `image`, `redaction_attestation`, `redaction_confirmed_at`; header `X-Redaction-Proof`).

---

## Privacy & security notes

- **Zero-PII boundary:** only freshly re-encoded redacted images cross the boundary; the original file, file name, EXIF/GPS, and camera timestamps stay in the browser tab.
- **Container validation** at the inference worker is a whitelist: PNG chunks limited to `IHDR/PLTE/IDAT/IEND/sRGB/gAMA/cHRM/pHYs/bKGD/tRNS/iCCP`; WebP chunks limited to `VP8 /VP8L/VP8X/ALPH/ANIM/ANMF/ICCP`. Anything else (`eXIf`, `tEXt`, `zTXt`, `iTXt`, `tIME`, private chunks) is rejected before decoding.
- **Proof binding:** `X-Redaction-Proof = HMAC_SHA256(INFERENCE_SHARED_SECRET, sha256(image_bytes) + ":" + redaction_confirmed_at)`. The inference worker verifies it independently; the web gateway also rejects missing/stale/future attestations before forwarding.
- **Auth:** passwords are `scrypt` hashes with per-user salts; sessions are random 256-bit tokens stored only as SHA-256 hashes; cookies are `HttpOnly`, `SameSite=Lax`, and `Secure` on HTTPS origins. Optional TOTP MFA uses AES-256-GCM encrypted secrets, SHA-256 hashed single-use recovery codes, hashed short-lived challenges, ±1 time-step drift, and replay rejection via `last_used_step`. Failed password, MFA verification, and MFA management attempts share a fixed-window account/IP limiter persisted in Postgres (`rate_limit_buckets`) so limits apply across web replicas; successful sign-in clears the account bucket.
- **Storage:** AES-256-GCM with a random 96-bit IV per file and 128-bit auth tag; storage paths are validated to stay inside `STORAGE_DIR`.
- **Headers:** `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, restrictive `Permissions-Policy`; public handoff responses add `no-store`, `noindex`, `no-referrer`, and a strict CSP. Public handoff HTML escapes all clinician/automated text.
- **Audit immutability and visibility:** PostgreSQL triggers reject updates/deletes on `override_events` and `audit_logs`. The public handoff only ever exposes the link ID and case ID, never the raw token. Admin account changes (create, disable, password reset, MFA reset) append de-identified events (target user ID/role, actor ID) to `audit_logs`; passwords are never logged. Administrators can review events in-app at `/admin/audit` (or `GET /api/admin/audit`), scoped to their own facility by case, actor, or recorded `facility_code` metadata; events with no facility attribution are omitted. Clinicians can review a single case's events in the **Case activity** panel on the case workspace (or `GET /api/cases/[id]/activity`), which is facility-scoped by the case guard and never exposes raw handoff tokens.
- **PWA:** offline fallback page, manifest, and cache-first shell assets; API calls are never cached by the service worker.

### Known MVP limitations

- Demo seeding and single-facility scoping (`facility_code`); there is no SSO/SAML/OIDC or email-based password recovery yet (signed-in clinicians can change their own password from **Security**). Facility administrators (`admin` role) can manage accounts in-app at `/admin/clinicians` and review the facility audit feed at `/admin/audit`; use `npm run db:clinician` for bootstrapping the first admin or break-glass recovery (see **Clinician account management**). Add SSO and email reset before a large public clinical deployment. TOTP MFA is available per account from **Security**. Brute-force protection (sign-in, MFA, MFA management, and password change) is a Postgres-backed fixed-window limiter (`LOGIN_RATE_LIMIT_*`, migration `0003_rate_limits.sql`), shared across replicas and purged with retention; add an edge WAF/Redis limiter for higher-volume deployments.
- The inference worker is a classical signal-processing pipeline tuned for clean synthetic strips; it is decision support, not a validated diagnostic model.
- Encrypted image storage defaults to a local filesystem volume; set `STORAGE_BACKEND=postgres` (migration `0004_case_images.sql`) to keep AES-256-GCM ciphertext in the database across serverless/multi-instance deployments, or swap in object storage behind the same `storage.ts` interface.
- Retention purge runs automatically via Vercel Cron (`apps/web/vercel.json` → `/api/internal/purge` with `CRON_SECRET`), the Docker entrypoint loop (`PURGE_INTERVAL_SECONDS`, default daily), or the self-hosted Node in-process scheduler; set `PURGE_SCHEDULER=off` and schedule `npm run db:purge` / the HTTP endpoint if you prefer external cron. The purge is concurrency-safe and only writes `case_purged` events for rows it actually deletes.
- The seeded demo clinician (`doctor@cardiobridge.local` / `demo1234`) is intended for demos only — create a real account with `db:clinician create`, verify sign-in, then run `db:clinician disable --email doctor@cardiobridge.local` before holding real patient data (and set `SEED_DEMO_CLINICIAN=false` on Docker hosts).
