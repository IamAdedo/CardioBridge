export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  if (process.env.VERCEL) return;
  if (process.env.NEXT_TEST === "1") return;

  const { startRetentionScheduler } = await import("./lib/retention-scheduler");
  startRetentionScheduler();
}
