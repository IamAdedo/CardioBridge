import { getCurrentSessionTokenHash, getSessionUser } from "@/lib/auth";
import {
  changeOwnPassword,
  PasswordChangeError,
  validatePasswordChangeInput,
} from "@/lib/account";
import { writeAudit } from "@/lib/cases";
import { jsonError, jsonOk, readJsonBody } from "@/lib/http";
import {
  beginMfaManagement,
  recordMfaManagementFailure,
  resetMfaManagementLimit,
} from "@/lib/mfa-management";

interface PasswordChangeBody {
  current_password?: unknown;
  new_password?: unknown;
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthenticated", "Sign in to continue.");

  const body = await readJsonBody<PasswordChangeBody>(request);
  const validation = validatePasswordChangeInput(body ?? {});
  if (!validation.ok) {
    return jsonError(400, "invalid_request", validation.message);
  }

  const { blocked, context } = await beginMfaManagement(
    "password-change",
    user.id,
    request,
    "password_change_rate_limited",
  );
  if (blocked) return blocked;

  try {
    const currentSessionTokenHash = await getCurrentSessionTokenHash();
    if (!currentSessionTokenHash) {
      return jsonError(401, "unauthenticated", "Sign in to continue.");
    }

    const result = await changeOwnPassword({
      userId: user.id,
      currentSessionTokenHash,
      currentPassword: validation.value.currentPassword,
      newPassword: validation.value.newPassword,
    });
    await resetMfaManagementLimit(context);
    return jsonOk({ changed: true, sessions_revoked: result.sessionsRevoked });
  } catch (error) {
    if (error instanceof PasswordChangeError) {
      if (error.code === "invalid_credentials") {
        await recordMfaManagementFailure(context);
        await writeAudit(null, user.id, null, "password_change_failed", {
          reason: "invalid_credentials",
        });
      }
      return jsonError(error.status, error.code, error.message);
    }
    console.error("password change failed", error instanceof Error ? error.message : error);
    return jsonError(500, "server_error", "Unable to change your password right now.");
  }
}
