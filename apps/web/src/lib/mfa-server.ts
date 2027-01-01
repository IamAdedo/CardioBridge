import { randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { query, withTransaction } from "./db";
import {
  buildOtpauthUri,
  decryptMfaSecret,
  encryptMfaSecret,
  generateBackupCodes,
  generateTotpSecret,
  hashBackupCode,
  normalizeBackupCode,
  verifyTotp,
} from "./mfa";
import { hashToken } from "./privacy-server";
import type { Role } from "./types";

export interface MfaStatus {
  enabled: boolean;
  pending: boolean;
  backupCodesRemaining: number;
  confirmedAt: string | null;
}

export interface MfaChallengeInfo {
  id: string;
  userId: string;
  attempts: number;
}

export type SecondFactorResult =
  | { ok: true; method: "totp" | "backup_code"; step?: number }
  | { ok: false; reason: "invalid_code" | "replayed" | "no_mfa" };

export async function getMfaStatus(userId: string): Promise<MfaStatus> {
  const result = await query<{ confirmed_at: Date | null; backup_codes_remaining: string | number }>(
    `select m.confirmed_at,
            (select count(*) from mfa_backup_codes b
              where b.user_id = m.user_id and b.used_at is null) as backup_codes_remaining
       from user_mfa m
      where m.user_id = $1`,
    [userId],
  );
  if (result.rows.length === 0) {
    return { enabled: false, pending: false, backupCodesRemaining: 0, confirmedAt: null };
  }
  const row = result.rows[0];
  const confirmedAt = row.confirmed_at ? new Date(row.confirmed_at).toISOString() : null;
  return {
    enabled: confirmedAt !== null,
    pending: confirmedAt === null,
    backupCodesRemaining: Number(row.backup_codes_remaining ?? 0),
    confirmedAt,
  };
}

export async function startMfaEnrollment(
  userId: string,
  email: string,
): Promise<
  | { ok: true; secret: string; otpauthUri: string }
  | { ok: false; reason: "already_enabled" }
> {
  const existing = await query<{ confirmed_at: Date | null }>(
    "select confirmed_at from user_mfa where user_id = $1",
    [userId],
  );
  if (existing.rows[0]?.confirmed_at) return { ok: false, reason: "already_enabled" };

  const secret = generateTotpSecret();
  const ciphertext = encryptMfaSecret(secret);
  await withTransaction(async (client) => {
    await client.query(
      `insert into user_mfa (user_id, secret_ciphertext, confirmed_at, last_used_step, created_at, updated_at)
       values ($1, $2, null, null, now(), now())
       on conflict (user_id) do update
         set secret_ciphertext = excluded.secret_ciphertext,
             confirmed_at = null,
             last_used_step = null,
             updated_at = now()`,
      [userId, ciphertext],
    );
    await client.query("delete from mfa_backup_codes where user_id = $1", [userId]);
  });
  return { ok: true, secret, otpauthUri: buildOtpauthUri({ secret, email }) };
}

export async function confirmMfaEnrollment(
  userId: string,
  code: string,
): Promise<
  | { ok: true; backupCodes: string[]; step: number }
  | { ok: false; reason: "not_started" | "already_enabled" | "invalid_code" }
> {
  return withTransaction(async (client) => {
    const result = await client.query<{ secret_ciphertext: string; confirmed_at: Date | null }>(
      "select secret_ciphertext, confirmed_at from user_mfa where user_id = $1 for update",
      [userId],
    );
    const row = result.rows[0];
    if (!row) return { ok: false as const, reason: "not_started" as const };
    if (row.confirmed_at) return { ok: false as const, reason: "already_enabled" as const };
    let secret: string;
    try {
      secret = decryptMfaSecret(row.secret_ciphertext);
    } catch {
      return { ok: false as const, reason: "invalid_code" as const };
    }
    const verification = verifyTotp(secret, code, { lastUsedStep: null });
    if (!verification.valid || verification.step === undefined) {
      return { ok: false as const, reason: "invalid_code" as const };
    }
    const backupCodes = generateBackupCodes();
    await client.query(
      "update user_mfa set confirmed_at = now(), last_used_step = $2, updated_at = now() where user_id = $1",
      [userId, verification.step],
    );
    await client.query("delete from mfa_backup_codes where user_id = $1", [userId]);
    await insertBackupCodes(client, userId, backupCodes);
    return { ok: true as const, backupCodes, step: verification.step };
  });
}

async function insertBackupCodes(client: PoolClient, userId: string, codes: string[]): Promise<void> {
  for (const code of codes) {
    await client.query("insert into mfa_backup_codes (user_id, code_hash) values ($1, $2)", [
      userId,
      hashBackupCode(code),
    ]);
  }
}

export async function verifySecondFactor(userId: string, rawCode: string): Promise<SecondFactorResult> {
  const result = await query<{
    secret_ciphertext: string;
    last_used_step: string | number | null;
  }>(
    `select secret_ciphertext, last_used_step
       from user_mfa
      where user_id = $1 and confirmed_at is not null`,
    [userId],
  );
  const row = result.rows[0];
  if (!row) return { ok: false, reason: "no_mfa" };

  const trimmed = rawCode.trim();
  const normalized = normalizeBackupCode(trimmed);
  const looksLikeBackupCode = normalized.length === 8 && !/^\d{6}$/.test(trimmed);
  if (looksLikeBackupCode) {
    const consumed = await query<{ id: string }>(
      `update mfa_backup_codes
          set used_at = now()
        where user_id = $1 and code_hash = $2 and used_at is null
       returning id`,
      [userId, hashBackupCode(trimmed)],
    );
    if (consumed.rowCount && consumed.rowCount > 0) {
      return { ok: true, method: "backup_code" };
    }
    return { ok: false, reason: "invalid_code" };
  }

  let secret: string;
  try {
    secret = decryptMfaSecret(row.secret_ciphertext);
  } catch {
    return { ok: false, reason: "invalid_code" };
  }
  const lastUsedStep = row.last_used_step != null ? Number(row.last_used_step) : null;
  const verification = verifyTotp(secret, trimmed, { lastUsedStep });
  if (!verification.valid || verification.step === undefined) {
    return { ok: false, reason: verification.replayed ? "replayed" : "invalid_code" };
  }
  // Atomic compare-and-set prevents two concurrent requests accepting the same time-step.
  const updated = await query(
    `update user_mfa
        set last_used_step = $2, updated_at = now()
      where user_id = $1 and confirmed_at is not null
        and (last_used_step is null or last_used_step < $2)`,
    [userId, verification.step],
  );
  if (!updated.rowCount) return { ok: false, reason: "replayed" };
  return { ok: true, method: "totp", step: verification.step };
}

export async function regenerateBackupCodes(userId: string): Promise<string[]> {
  const codes = generateBackupCodes();
  await withTransaction(async (client) => {
    await client.query("delete from mfa_backup_codes where user_id = $1", [userId]);
    await insertBackupCodes(client, userId, codes);
  });
  return codes;
}

export async function disableMfa(userId: string): Promise<void> {
  await withTransaction(async (client) => {
    await client.query("delete from mfa_challenges where user_id = $1", [userId]);
    await client.query("delete from mfa_backup_codes where user_id = $1", [userId]);
    await client.query("delete from user_mfa where user_id = $1", [userId]);
  });
}

export async function createMfaChallenge(
  userId: string,
  ttlSeconds: number,
): Promise<{ token: string; expiresAt: Date; ttlSeconds: number }> {
  const token = randomBytes(32).toString("base64url");
  const ttl = Math.max(60, Math.floor(ttlSeconds));
  const expiresAt = new Date(Date.now() + ttl * 1000);
  await query(
    `insert into mfa_challenges (user_id, token_hash, expires_at)
     values ($1, $2, $3)`,
    [userId, hashToken(token), expiresAt.toISOString()],
  );
  // Opportunistic cleanup of stale challenges; bounded so a busy table does not slow login.
  await query(
    `delete from mfa_challenges
      where ctid in (
        select ctid from mfa_challenges
         where expires_at < now() - interval '1 day'
            or (consumed_at is not null and consumed_at < now() - interval '1 day')
         limit 100
      )`,
  ).catch(() => undefined);
  return { token, expiresAt, ttlSeconds: ttl };
}

export async function getMfaChallenge(token: string): Promise<MfaChallengeInfo | null> {
  if (!token || token.length > 256) return null;
  const result = await query<{ id: string; user_id: string; attempts: number }>(
    `select id, user_id, attempts
       from mfa_challenges
      where token_hash = $1 and consumed_at is null and expires_at > now()`,
    [hashToken(token)],
  );
  const row = result.rows[0];
  if (!row) return null;
  return { id: row.id, userId: row.user_id, attempts: row.attempts };
}

export async function recordMfaChallengeFailure(challengeId: string): Promise<number> {
  const result = await query<{ attempts: number }>(
    "update mfa_challenges set attempts = attempts + 1 where id = $1 returning attempts",
    [challengeId],
  );
  return result.rows[0]?.attempts ?? 0;
}

export async function consumeMfaChallenge(challengeId: string): Promise<boolean> {
  const result = await query<{ id: string }>(
    "update mfa_challenges set consumed_at = now() where id = $1 and consumed_at is null returning id",
    [challengeId],
  );
  return Boolean(result.rowCount && result.rowCount > 0);
}

export async function getUserPasswordHash(userId: string): Promise<string | null> {
  const result = await query<{ password_hash: string }>("select password_hash from users where id = $1", [userId]);
  return result.rows[0]?.password_hash ?? null;
}

export interface SessionUserRow {
  id: string;
  email: string;
  full_name: string;
  role: Role;
  facility_code: string;
  verified_at: Date | null;
}

export async function getUserForSession(userId: string): Promise<SessionUserRow | null> {
  const result = await query<SessionUserRow>(
    `select id, email, full_name, role, facility_code, verified_at
       from users where id = $1`,
    [userId],
  );
  return result.rows[0] ?? null;
}
