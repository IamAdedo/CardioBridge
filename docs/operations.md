# Operations: retention purge and scheduling

This runbook covers CardioBridge's retention purge, how to run it on every supported deployment, and how the Vercel Cron Job is configured, verified, and operated.

## What the purge does

The purge is implemented in two equivalent places:

- **HTTP endpoint (Vercel Cron / external callers):** `GET` or `POST /api/internal/purge`
  → `apps/web/src/app/api/internal/purge/route.ts` → `apps/web/src/lib/retention.ts`
- **CLI script (Docker / bare-metal / manual):** `apps/web/scripts/purge-expired.mjs`
  → exposed as `npm run db:purge` and copied into the Docker image at `/app/scripts/purge-expired.mjs`

Both perform the same work:

1. **Find expired cases:** rows in `cases` where `expires_at <= now()` or `created_at <= now() - RETENTION_DAYS` (default `30` days) and not already purged.
2. **Delete the encrypted image payload first:**
   - `STORAGE_BACKEND=filesystem`: unlink the encrypted file under `STORAGE_DIR`, refusing paths outside the storage root.
   - `STORAGE_BACKEND=postgres`: `db://cases/<id>.enc` — delete the `case_images` row in the same database transaction as the case.
3. **Delete the case row** and let `handoff_links` cascade.
4. **Append `case_purged`** to the immutable `audit_logs` table (`{ "reason": "retention_policy", "retention_days": 30, "facility_code": "..." }`). The event is written only by the purge that actually deletes the case row, so concurrent/duplicate runs do not double-audit. The recorded `facility_code` keeps the event visible in that facility's admin audit trail (`/admin/audit`) even after the case row is gone.
5. **Delete housekeeping rows:** expired `sessions`, expired or consumed (`> 1 day`) `mfa_challenges`, and expired `rate_limit_buckets`.

Never deleted: `audit_logs` and `override_events` (append-only by database trigger). Audit history intentionally survives case retention.

### Failure and concurrency behavior

- Safe to run repeatedly and concurrently: case deletion is guarded by `DELETE ... RETURNING`, and only the winning purge writes `case_purged`.
- A case whose image deletion fails with an error other than "file not found" is skipped for that run; the rest continue. HTTP/CLI results report an error count and exit non-zero for the CLI.
- The purge is idempotent and reconciliation-based, matching Vercel Cron's best-effort, at-most/at-least-once delivery.
- On Vercel, a failed invocation is **not retried** automatically; the next day's run catches anything still expired.

### Configuration

| Variable | Default | Notes |
|----------|---------|-------|
| `RETENTION_DAYS` | `30` | Retention window in days (minimum `1`). |
| `PURGE_INTERVAL_SECONDS` | `86400` | Cadence for Docker entrypoint loop and self-hosted Node scheduler; `0` disables both. |
| `PURGE_SCHEDULER` | `auto` | `auto` = in-process scheduler on self-hosted Node, skipped on Vercel and when Docker sets `entrypoint`; `off` = external scheduling only; `entrypoint` = Docker entrypoint owns the loop. |
| `CRON_SECRET` | unset | Bearer secret required by `/api/internal/purge`; Vercel sends it automatically as `Authorization: Bearer <CRON_SECRET>`. Use at least 16 random header-safe characters (letters/numbers). |
| `STORAGE_BACKEND` | `filesystem` | `filesystem` or `postgres`; purge handles both. |
| `STORAGE_DIR` | `./.data/storage` | Filesystem storage root when `STORAGE_BACKEND=filesystem`. |
| `DATABASE_URL_DIRECT` | falls back to `DATABASE_URL` | Connection used by the CLI scripts (Neon direct URL). |

## Running the purge by deployment

### Vercel (automatic)

The web project `cardiobridge` has a daily Vercel Cron Job defined in `apps/web/vercel.json`:

```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "crons": [
    {
      "path": "/api/internal/purge",
      "schedule": "0 3 * * *"
    }
  ]
}
```

- Schedule: daily at **03:00 UTC** (on the Hobby plan Vercel may run it anytime between 03:00 and 03:59 UTC).
- Vercel invokes the production deployment's `GET /api/internal/purge` with `Authorization: Bearer <CRON_SECRET>`.
- Manual trigger (does not require knowing `CRON_SECRET`):

  ```bash
  MSYS_NO_PATHCONV=1 vercel crons run /api/internal/purge --project cardiobridge --scope iamadedo
  ```

  On Windows Git Bash, `MSYS_NO_PATHCONV=1` prevents `/api/...` from being rewritten to `C:/Program Files/Git/api/...`.

- Direct HTTP call (useful outside Vercel or for monitoring), using a secret from your own environment:

  ```bash
  curl -fsS -H "Authorization: Bearer $CRON_SECRET" \
    https://cardiobridge.vercel.app/api/internal/purge
  ```

  Response: `200` with JSON counts (`cases`, `sessions`, `challenges`, `rateLimits`, `errors`); `401` on bad/missing auth; `503` if `CRON_SECRET` is not configured.

### Docker Compose / Docker host / Docker on a LAN server

`apps/web/docker-entrypoint.sh` applies migrations, optionally seeds, runs the purge at container boot, schedules it every `PURGE_INTERVAL_SECONDS`, sets `PURGE_SCHEDULER=entrypoint` (so the Next.js in-process scheduler does not duplicate it), and starts Next.

Manual run:

```bash
docker compose exec web node /app/scripts/purge-expired.mjs
```

Change cadence in `.env`:

```dotenv
RETENTION_DAYS=30
PURGE_INTERVAL_SECONDS=86400  # set 0 to disable
```

### Self-hosted Node / local LAN server (`npm start`)

When `PURGE_SCHEDULER=auto` (default), Next.js instrumentation (`apps/web/src/instrumentation.ts` → `retention-scheduler.ts`) starts a background scheduler at server boot and every `PURGE_INTERVAL_SECONDS`. It is skipped automatically on Vercel and inside the Docker entrypoint.

Manual run:

```bash
npm --prefix apps/web run db:purge
```

For a LAN-hosted server without Docker, set `NEXT_PUBLIC_APP_URL=http://<lan-ip>:3000` (and `COOKIE_SECURE=false` if using plain HTTP) so handoff links work for other devices on the LAN.

### External cron / systemd / Windows Task Scheduler

Set `PURGE_SCHEDULER=off` if you want the platform scheduler to be the only trigger, then run either the CLI or the HTTP endpoint.

Crontab example:

```cron
0 3 * * * cd /opt/CardioBridge && npm --prefix apps/web run db:purge >> /var/log/cardiobridge-purge.log 2>&1
```

systemd timer example:

```ini
# /etc/systemd/system/cardiobridge-purge.service
[Service]
Type=oneshot
WorkingDirectory=/opt/CardioBridge
ExecStart=/usr/bin/npm --prefix apps/web run db:purge
```

```ini
# /etc/systemd/system/cardiobridge-purge.timer
[Unit]
Description=CardioBridge retention purge

[Timer]
OnCalendar=*-*-* 03:00:00
Persistent=true

[Install]
WantedBy=timers.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now cardiobridge-purge.timer
```

Windows Task Scheduler (run daily as the service account that owns the env):

```powershell
schtasks /Create /TN "CardioBridge retention purge" /SC DAILY /ST 03:00 `
  /TR "cmd /c cd /d C:\CardioBridge && npm --prefix apps/web run db:purge"
```

You can also call `POST /api/internal/purge` from any scheduler with the `Authorization: Bearer <CRON_SECRET>` header.

## Vercel Cron: getting it working and operating it

### How it is enabled in this repository

1. **Cron definitions live in the web project root:** because the Vercel project `cardiobridge` has Root Directory `apps/web`, the config file is `apps/web/vercel.json` (not the repository root). If the Root Directory ever changes, move `vercel.json` with it.
2. **The route exists and is dynamic:** `apps/web/src/app/api/internal/purge/route.ts` exports `GET` (and `POST`) plus `runtime = "nodejs"` and `dynamic = "force-dynamic"` so invocations are always executed, not cached.
3. **The secret is set in Vercel:** `CRON_SECRET` is configured on the `cardiobridge` project for Production (also Preview/Development for parity). Generate and set a new one with:

   ```bash
   openssl rand -hex 32
   # Dashboard: Project cardiobridge -> Settings -> Environment Variables -> CRON_SECRET (Production)
   # Or CLI (value is read from stdin):
   vercel env add CRON_SECRET production --project cardiobridge --scope iamadedo
   ```

   Vercel only sends the secret on cron requests when the variable exists; the app returns `401` if the header does not match and `503` if the variable is missing in the deployment.
4. **Deploy to production:** commit/push to `main` (or run `vercel --prod --project cardiobridge --scope iamadedo`). Cron changes only take effect after the deployment is built and production. The `.next`/Vercel build output registers the `crons` array from `apps/web/vercel.json`.

### How to verify it is active

```bash
# List registered cron jobs (reads the deployed project)
vercel crons list --project cardiobridge --scope iamadedo

# Machine-readable output
vercel crons list --project cardiobridge --scope iamadedo --json
```

Expected entry:

```text
/api/internal/purge    0 3 * * *
```

In the Vercel dashboard: select project **cardiobridge** → **Observability** → **Schedules** → **Cron Jobs** tab. The job should be listed with path `/api/internal/purge` and schedule `0 3 * * *`.

Trigger it once manually without waiting for 03:00 UTC:

```bash
MSYS_NO_PATHCONV=1 vercel crons run /api/internal/purge --project cardiobridge --scope iamadedo
```

Then confirm the invocation in **Cron Jobs → View Logs** (or runtime logs filtered to `/api/internal/purge`). A successful run writes a stdout line like:

```text
[cardiobridge] Purged 0 expired case(s), 0 session(s), 0 MFA challenge(s), 0 rate-limit bucket(s).
```

A `401` on every invocation means `CRON_SECRET` was changed without redeploying, is missing for Production, or contains characters/whitespace not valid in an HTTP header. Choose a hex secret (`openssl rand -hex 32`) to avoid that.

### Changing or disabling the schedule

- **Change cadence/expression:** edit `apps/web/vercel.json` and redeploy. For example `15 2 * * *` runs daily at 02:15 UTC on Pro/Enterprise; on Hobby the cadence must be at most once per day and the invocation may happen anywhere within the scheduled hour.
- **Remove the job:** delete the `crons` entry and redeploy.
- **Pause without redeploying:** project **Observability → Schedules → Cron Jobs → Disable Cron Jobs** in the dashboard. Re-enable on the same tab.
- **Plan limits:** Cron Jobs are available on all plans. Hobby allows once-per-day schedules; Pro/Enterprise allow more frequent schedules. Vercel Cron delivery is best-effort (may run late, be skipped on transient network failures, or run twice); the purge is idempotent and safe to repeat. Vercel does not retry failed invocations.

### Rotating `CRON_SECRET`

See [Key and secret management](../README.md#key-and-secret-management). Update `CRON_SECRET` in the Production environment, redeploy, wait for the new deployment to become Current, then check the next invocation in **Cron Jobs → View Logs** returns `200`. Each deployment uses its own captured copy of `CRON_SECRET`; Vercel sends the same deployment's copy in the header.

### Legacy Cron Jobs vs Schedules

Vercel currently lists this feature under **Cron Jobs** (via `vercel crons`) and accepts the `crons` array in `vercel.json`. Vercel has announced that Cron Jobs will migrate to **Schedules** (`schedules` in `vercel.json`/`vercel.ts`, with timezones, jitter, and queue/function targets). If your project shows a migration prompt or `crons` is no longer accepted at deploy time, replace the `crons` entry with equivalent `schedules` configuration pointing at `/api/internal/purge` with `requestMethod: "GET"` and **remove** the `crons` entry in the same change so the purge does not run twice. Regardless of mechanism, the purge endpoint and secret handling stay the same.

## Verifying a purge deleted what it should

Useful read-only checks against the production database (never select `case_images.ciphertext` or `user_mfa.secret_ciphertext`):

```sql
-- Should drop to 0 after a purge for expired cases
select count(*) from cases where expires_at <= now();

-- Corresponding encrypted payloads should also be gone
select count(*) from case_images ci
  left join cases c on c.id = ci.case_id
 where c.id is null;

-- Audit trail should record purges and remain immutable
select event_type, count(*) from audit_logs group by event_type order by event_type;
```

Retention never deletes `audit_logs` or `override_events`; purged cases are represented by `case_purged` audit events with `case_id` retained for audit continuity.
