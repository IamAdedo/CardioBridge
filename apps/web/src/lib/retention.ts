import { unlink } from "node:fs/promises";
import path from "node:path";
import { getPool } from "./db";

const DATABASE_PATH_PATTERN =
  /^db:\/\/cases\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.enc$/i;

export interface RetentionPurgeResult {
  retentionDays: number;
  cases: number;
  sessions: number;
  challenges: number;
  rateLimits: number;
  errors: number;
}

interface ExpiredCaseRow {
  id: string;
  facility_code: string;
  redacted_image_path: string;
}

function getStorageRoot(): string {
  const configured = process.env.STORAGE_DIR;
  return path.resolve(
    configured && configured.trim().length > 0
      ? configured
      : path.join(process.cwd(), ".data", "storage"),
  );
}

function resolveStoragePath(relativePath: string): string {
  if (!relativePath || path.isAbsolute(relativePath)) {
    throw new Error("Invalid storage path.");
  }
  const root = getStorageRoot();
  const resolved = path.resolve(root, relativePath);
  if (!resolved.startsWith(root + path.sep)) {
    throw new Error("Refusing to purge a path outside the storage root.");
  }
  return resolved;
}

/**
 * Deletes expired cases (and their encrypted image payloads), expired sessions,
 * consumed/expired MFA challenges, and expired rate-limit buckets.
 * Immutable audit rows survive; a case_purged event is appended only by the
 * purge that actually deletes the case row.
 */
export async function runRetentionPurge(): Promise<RetentionPurgeResult> {
  const retentionDays = Math.max(1, Number(process.env.RETENTION_DAYS || 30));
  const client = await getPool().connect();
  let purgedCases = 0;
  let errors = 0;

  try {
    const expired = await client.query<ExpiredCaseRow>(
      `select id, facility_code, redacted_image_path
         from cases
        where purged_at is null
          and (expires_at <= now() or created_at <= now() - ($1::int * interval '1 day'))
        order by created_at asc`,
      [retentionDays],
    );

    for (const row of expired.rows) {
      const isDatabasePath = row.redacted_image_path.startsWith("db://");
      if (isDatabasePath) {
        if (!DATABASE_PATH_PATTERN.test(row.redacted_image_path)) {
          console.error(`Skipping case ${row.id}: invalid database storage path.`);
          errors += 1;
          continue;
        }
      } else {
        try {
          await unlink(resolveStoragePath(row.redacted_image_path));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            console.error(
              `Failed to delete image for case ${row.id}: ${
                error instanceof Error ? error.message : "unknown error"
              }`,
            );
            errors += 1;
            continue;
          }
        }
      }

      await client.query("begin");
      try {
        if (isDatabasePath) {
          await client.query("delete from case_images where case_id = $1", [row.id]);
        }
        // Concurrency-safe: only the purge that actually deletes the row writes the audit event.
        const deleted = await client.query<{ id: string }>(
          "delete from cases where id = $1 returning id",
          [row.id],
        );
        if ((deleted.rowCount ?? 0) > 0) {
          await client.query(
            `insert into audit_logs (case_id, actor_id, event_type, metadata)
             values ($1, null, 'case_purged', $2::jsonb)`,
            [
              row.id,
              JSON.stringify({
                reason: "retention_policy",
                retention_days: retentionDays,
                facility_code: row.facility_code,
              }),
            ],
          );
          purgedCases += 1;
        }
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        errors += 1;
        console.error(
          `Failed to purge case ${row.id}: ${error instanceof Error ? error.message : "unknown error"}`,
        );
      }
    }

    const sessions = await client.query("delete from sessions where expires_at <= now()");
    const challenges = await client.query(
      `delete from mfa_challenges
        where expires_at <= now()
           or (consumed_at is not null and consumed_at <= now() - interval '1 day')`,
    );
    const rateLimits = await client.query("delete from rate_limit_buckets where reset_at <= now()");

    return {
      retentionDays,
      cases: purgedCases,
      sessions: sessions.rowCount ?? 0,
      challenges: challenges.rowCount ?? 0,
      rateLimits: rateLimits.rowCount ?? 0,
      errors,
    };
  } finally {
    client.release();
  }
}
