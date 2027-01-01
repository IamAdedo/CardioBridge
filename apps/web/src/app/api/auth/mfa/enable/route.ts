import { getSessionUser } from "@/lib/auth";
import { writeAudit } from "@/lib/cases";
import { jsonError, jsonOk, readJsonBody } from "@/lib/http";
import {
  beginMfaManagement,
  recordMfaManagementFailure,
  resetMfaManagementLimit,
} from "@/lib/mfa-management";
import { confirmMfaEnrollment } from "@/lib/mfa-server";

interface EnableBody {
  code?: unknown;
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthenticated", "Sign in to continue.");

  const body = await readJsonBody<EnableBody>(request);
  if (!body || typeof body.code !== "string") {
    return jsonError(400, "invalid_request", "Verification code is required.");
  }
  const code = body.code.trim();
  if (!code || code.length > 32) {
    return jsonError(400, "invalid_request", "Verification code is required.");
  }

  const { blocked, context } = await beginMfaManagement("mfa-enable", user.id, request);
  if (blocked) return blocked;

  try {
    const result = await confirmMfaEnrollment(user.id, code);
    if (!result.ok) {
      if (result.reason === "not_started") {
        return jsonError(400, "mfa_not_started", "Start two-factor setup before confirming a code.");
      }
      if (result.reason === "already_enabled") {
        await resetMfaManagementLimit(context);
        return jsonError(409, "mfa_already_enabled", "Two-factor authentication is already enabled.");
      }
      await recordMfaManagementFailure(context);
      await writeAudit(null, user.id, null, "mfa_enable_failed", { reason: "invalid_code" });
      return jsonError(400, "invalid_code", "Incorrect verification code.");
    }

    await resetMfaManagementLimit(context);
    await writeAudit(null, user.id, null, "mfa_enabled", {
      method: "totp",
      backup_codes: result.backupCodes.length,
    });
    return jsonOk({
      enabled: true,
      backup_codes: result.backupCodes,
      backup_codes_remaining: result.backupCodes.length,
    });
  } catch (error) {
    console.error("mfa enable failed", error instanceof Error ? error.message : error);
    return jsonError(500, "server_error", "Unable to enable two-factor authentication right now.");
  }
}
