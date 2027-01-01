import { getSessionUser, verifyPassword } from "@/lib/auth";
import { writeAudit } from "@/lib/cases";
import { jsonError, jsonOk, readJsonBody } from "@/lib/http";
import {
  beginMfaManagement,
  recordMfaManagementFailure,
  resetMfaManagementLimit,
} from "@/lib/mfa-management";
import { getUserPasswordHash, regenerateBackupCodes, verifySecondFactor } from "@/lib/mfa-server";

interface RegenerateBody {
  password?: unknown;
  code?: unknown;
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthenticated", "Sign in to continue.");

  const body = await readJsonBody<RegenerateBody>(request);
  if (
    !body ||
    typeof body.password !== "string" ||
    body.password.length === 0 ||
    body.password.length > 256 ||
    typeof body.code !== "string" ||
    body.code.trim().length === 0 ||
    body.code.trim().length > 64
  ) {
    return jsonError(400, "invalid_request", "Password and verification code are required.");
  }

  const { blocked, context } = await beginMfaManagement("mfa-backup-codes", user.id, request);
  if (blocked) return blocked;

  try {
    const hash = await getUserPasswordHash(user.id);
    if (!hash || !verifyPassword(body.password, hash)) {
      await recordMfaManagementFailure(context);
      await writeAudit(null, user.id, null, "mfa_backup_codes_failed", { reason: "invalid_credentials" });
      return jsonError(401, "invalid_credentials", "Incorrect password.");
    }

    const result = await verifySecondFactor(user.id, body.code);
    if (!result.ok) {
      if (result.reason === "no_mfa") {
        await resetMfaManagementLimit(context);
        return jsonError(409, "mfa_not_enabled", "Two-factor authentication is not enabled.");
      }
      await recordMfaManagementFailure(context);
      await writeAudit(null, user.id, null, "mfa_backup_codes_failed", { reason: result.reason });
      if (result.reason === "replayed") {
        return jsonError(
          401,
          "code_replayed",
          "This verification code was already used. Wait for the next code and try again.",
        );
      }
      return jsonError(401, "invalid_code", "Incorrect verification code.");
    }

    const backupCodes = await regenerateBackupCodes(user.id);
    await resetMfaManagementLimit(context);
    await writeAudit(null, user.id, null, "mfa_backup_codes_regenerated", {
      count: backupCodes.length,
      method: result.method,
    });
    return jsonOk({
      backup_codes: backupCodes,
      backup_codes_remaining: backupCodes.length,
    });
  } catch (error) {
    console.error("mfa backup codes failed", error instanceof Error ? error.message : error);
    return jsonError(500, "server_error", "Unable to regenerate backup codes right now.");
  }
}
