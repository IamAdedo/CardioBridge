import { runRetentionPurge } from "./retention";

declare global {
  // eslint-disable-next-line no-var
  var __cardiobridgeRetentionSchedulerStarted: boolean | undefined;
}

/**
 * Starts the in-process retention scheduler for self-hosted Node servers
 * (including LAN deployments started with `npm start`).
 *
 * Vercel uses the Cron entry in `vercel.json` -> `/api/internal/purge` instead,
 * and the Docker entrypoint manages its own loop (`PURGE_SCHEDULER=entrypoint`).
 */
export function startRetentionScheduler(): void {
  if (globalThis.__cardiobridgeRetentionSchedulerStarted) return;
  if (process.env.VERCEL) return;

  const mode = (process.env.PURGE_SCHEDULER ?? "auto").trim().toLowerCase();
  if (mode !== "auto") return;

  const intervalSeconds = Number(process.env.PURGE_INTERVAL_SECONDS ?? 86400);
  if (!Number.isFinite(intervalSeconds) || intervalSeconds <= 0) return;

  globalThis.__cardiobridgeRetentionSchedulerStarted = true;
  console.log(`[cardiobridge] retention purge scheduled every ${intervalSeconds}s`);

  const run = (): void => {
    runRetentionPurge()
      .then((result) => {
        console.log(
          `[cardiobridge] Purged ${result.cases} expired case(s) (retention ${result.retentionDays} days), ` +
            `${result.sessions} expired session(s), ${result.challenges} expired MFA challenge(s) ` +
            `and ${result.rateLimits} expired rate-limit bucket(s).`,
        );
      })
      .catch((error: unknown) => {
        console.error(
          `[cardiobridge] retention purge failed; will retry next interval: ${
            error instanceof Error ? error.message : "unknown error"
          }`,
        );
      });
  };

  const initial = setTimeout(run, 1000);
  initial.unref?.();
  const timer = setInterval(run, intervalSeconds * 1000);
  timer.unref?.();
}
