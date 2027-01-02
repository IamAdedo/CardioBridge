import type { PoolClient } from "pg";
import { query, withTransaction } from "./db";
import { writeAudit } from "./cases";

export interface UserSessionSummary {
  id: string;
  created_at: string;
  expires_at: string;
  current: boolean;
}

interface SessionRow {
  id: string;
  token_hash: string;
  created_at: Date;
  expires_at: Date;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** List active sessions for the signed-in user, flagging the caller's current session. */
export async function listUserSessions(
  userId: string,
  currentTokenHash: string,
): Promise<UserSessionSummary[]> {
  const result = await query<SessionRow>(
    `select id, token_hash, created_at, expires_at
       from sessions
      where user_id = $1 and expires_at > now()
      order by created_at desc`,
    [userId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    created_at: new Date(row.created_at).toISOString(),
    expires_at: new Date(row.expires_at).toISOString(),
    current: row.token_hash === currentTokenHash,
  }));
}

/** Revoke all active sessions for the user except the caller's current session. */
export async function revokeOtherUserSessions(
  userId: string,
  currentTokenHash: string,
): Promise<number> {
  return withTransaction(async (client) => {
    const revoked = await client.query(
      `delete from sessions
        where user_id = $1 and token_hash <> $2 and expires_at > now()
       returning id`,
      [userId, currentTokenHash],
    );
    const count = revoked.rowCount ?? 0;
    if (count > 0) {
      await writeAudit(client, userId, null, "sessions_revoked", {
        scope: "others",
        revoked_count: count,
      });
    }
    return count;
  });
}

export type RevokeSessionResult = "revoked" | "current" | "not_found";

/** Revoke one active session owned by the user. The current session is never revoked here. */
export async function revokeUserSession(
  userId: string,
  sessionId: string,
  currentTokenHash: string,
): Promise<RevokeSessionResult> {
  if (!UUID_PATTERN.test(sessionId)) return "not_found";
  return withTransaction(async (client) => {
    const revoked = await client.query<{ id: string }>(
      `delete from sessions
        where id = $1 and user_id = $2 and token_hash <> $3 and expires_at > now()
       returning id`,
      [sessionId, userId, currentTokenHash],
    );
    if (revoked.rowCount && revoked.rowCount > 0) {
      await writeAudit(client, userId, null, "session_revoked", { scope: "single" });
      return "revoked";
    }
    const current = await client.query<{ id: string }>(
      `select id from sessions
        where id = $1 and user_id = $2 and token_hash = $3 and expires_at > now()`,
      [sessionId, userId, currentTokenHash],
    );
    return current.rowCount && current.rowCount > 0 ? "current" : "not_found";
  });
}

// Exported for route tests that need a minimal client shape.
export type SessionTransactionClient = PoolClient;
