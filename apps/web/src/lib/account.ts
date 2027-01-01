import { withTransaction } from "./db";
import { writeAudit } from "./cases";
import { hashPassword, verifyPassword } from "./password";
import { validateClinicianPassword, type ValidationResult } from "./clinician-rules";

export interface PasswordChangeInput {
  currentPassword: string;
  newPassword: string;
}

export class PasswordChangeError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "PasswordChangeError";
    this.status = status;
    this.code = code;
  }
}

export function validatePasswordChangeInput(input: {
  current_password?: unknown;
  new_password?: unknown;
}): ValidationResult<PasswordChangeInput> {
  if (typeof input.current_password !== "string" || typeof input.new_password !== "string") {
    return { ok: false, message: "Current password and new password are required." };
  }
  if (input.current_password.length === 0 || input.current_password.length > 256) {
    return { ok: false, message: "Current password is required." };
  }
  const passwordError = validateClinicianPassword(input.new_password);
  if (passwordError) return { ok: false, message: passwordError };
  if (input.new_password === input.current_password) {
    return { ok: false, message: "New password must be different from your current password." };
  }
  return {
    ok: true,
    value: { currentPassword: input.current_password, newPassword: input.new_password },
  };
}

/**
 * Change the signed-in user's password after verifying the current one.
 * Revokes all other sessions and pending MFA challenges, keeping the current
 * session active, and appends a de-identified audit event (never the password).
 */
export async function changeOwnPassword(params: {
  userId: string;
  currentSessionTokenHash: string | null;
  currentPassword: string;
  newPassword: string;
}): Promise<{ sessionsRevoked: number }> {
  const { userId, currentSessionTokenHash, currentPassword, newPassword } = params;

  return withTransaction(async (client) => {
    const result = await client.query<{ password_hash: string }>(
      "select password_hash from users where id = $1 for update",
      [userId],
    );
    const row = result.rows[0];
    if (!row || !verifyPassword(currentPassword, row.password_hash)) {
      throw new PasswordChangeError(401, "invalid_credentials", "Current password is incorrect.");
    }
    if (newPassword === currentPassword) {
      throw new PasswordChangeError(
        400,
        "invalid_request",
        "New password must be different from your current password.",
      );
    }

    await client.query("update users set password_hash = $2 where id = $1", [
      userId,
      hashPassword(newPassword),
    ]);

    const revoked = currentSessionTokenHash
      ? await client.query(
          "delete from sessions where user_id = $1 and token_hash <> $2",
          [userId, currentSessionTokenHash],
        )
      : await client.query("delete from sessions where user_id = $1", [userId]);

    await client.query("delete from mfa_challenges where user_id = $1", [userId]);
    await writeAudit(client, userId, null, "password_changed", {
      sessions_revoked: revoked.rowCount ?? 0,
    });

    return { sessionsRevoked: revoked.rowCount ?? 0 };
  });
}
