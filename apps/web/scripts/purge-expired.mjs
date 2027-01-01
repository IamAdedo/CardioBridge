import { unlink } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { webRoot } from "./load-env.mjs";

const connectionString = process.env.DATABASE_URL_DIRECT || process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL_DIRECT or DATABASE_URL must be configured (see .env.example).");
  process.exit(1);
}

function sslConfig(url) {
  if (process.env.DATABASE_SSL === "false") return false;
  if (process.env.DATABASE_SSL === "true") return { rejectUnauthorized: false };
  if (/[?&]sslmode=require/.test(url) || url.includes("neon.tech")) return { rejectUnauthorized: false };
  return undefined;
}

const retentionDays = Math.max(1, Number(process.env.RETENTION_DAYS || 30));
const storageRoot = path.resolve(webRoot, process.env.STORAGE_DIR || ".data/storage");

function resolveStoragePath(relativePath) {
  const resolved = path.resolve(storageRoot, relativePath);
  if (!resolved.startsWith(storageRoot + path.sep)) {
    throw new Error(`Refusing to purge path outside storage root: ${relativePath}`);
  }
  return resolved;
}

const client = new pg.Client({ connectionString, ssl: sslConfig(connectionString) });
await client.connect();
try {
  const expired = await client.query(
    `select id, redacted_image_path, created_at, expires_at
       from cases
      where purged_at is null
        and (expires_at <= now() or created_at <= now() - ($1::int * interval '1 day'))
      order by created_at asc`,
    [retentionDays],
  );

  let purged = 0;
  for (const row of expired.rows) {
    const usesDatabaseStorage = row.redacted_image_path.startsWith("db://");
    if (!usesDatabaseStorage) {
      try {
        await unlink(resolveStoragePath(row.redacted_image_path));
      } catch (error) {
        if (error.code !== "ENOENT") {
          console.error(`Failed to delete image for case ${row.id}: ${error.message}`);
          continue;
        }
      }
    }
    await client.query("begin");
    try {
      if (usesDatabaseStorage) {
        await client.query("delete from case_images where case_id = $1", [row.id]);
      }
      // Concurrency-safe: only the purge that actually deletes the row writes the audit event.
      const deleted = await client.query("delete from cases where id = $1 returning id", [row.id]);
      if ((deleted.rowCount ?? 0) > 0) {
        await client.query(
          `insert into audit_logs (case_id, actor_id, event_type, metadata)
           values ($1, null, 'case_purged', $2::jsonb)`,
          [row.id, JSON.stringify({ reason: "retention_policy", retention_days: retentionDays })],
        );
        purged += 1;
      }
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      console.error(`Failed to purge case ${row.id}: ${error.message}`);
    }
  }

  const sessions = await client.query("delete from sessions where expires_at <= now()");
  const challenges = await client.query(
    `delete from mfa_challenges
      where expires_at <= now()
         or (consumed_at is not null and consumed_at <= now() - interval '1 day')`,
  );
  const rateLimits = await client.query("delete from rate_limit_buckets where reset_at <= now()");
  console.log(
    `Purged ${purged} expired case(s) (retention ${retentionDays} days), ` +
      `${sessions.rowCount ?? 0} expired session(s), ${challenges.rowCount ?? 0} expired MFA challenge(s) ` +
      `and ${rateLimits.rowCount ?? 0} expired rate-limit bucket(s).`,
  );
} finally {
  await client.end();
}
