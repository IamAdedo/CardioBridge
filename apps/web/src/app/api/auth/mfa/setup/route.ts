import { getSessionUser, verifyPassword } from "@/lib/auth";
import { writeAudit } from "@/lib/cases";
import { jsonError, jsonOk, readJsonBody } from "@/lib/http";
import {
  beginMfaManagement,
  recordMfaManagementFailure,
  resetMfaManagementLimit,
} from "@/lib/mfa-management";
import { getUserPasswordHash, startMfaEnrollment } from "@/lib/mfa-server";

interface SetupBody {
  password?: unknown;
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthenticated", "Sign in to continue.");

  const body = await readJsonBody<SetupBody>(request);
  if (!body || typeof body.password !== "string" || body.password.length === 0 || body.password.length > 256) {
    return jsonError(400, "invalid_request", "Password is required.");
  }

  const { blocked, context } = await beginMfaManagement("mfa-setup", user.id, request);
  if (blocked) return blocked;

  try {
    const hash = await getUserPasswordHash(user.id);
    if (!hash || !verifyPassword(body.password, hash)) {
      await recordMfaManagementFailure(context);
      await writeAudit(null, user.id, null, "mfa_setup_failed", { reason: "invalid_credentials" });
      return jsonError(401, "invalid_credentials", "Incorrect password.");
    }

    const result = await startMfaEnrollment(user.id, user.email);
    await resetMfaManagementLimit(context);
    if (!result.ok) {
      return jsonError(
        409,
        "mfa_already_enabled",
        "Two-factor authentication is already enabled. Disable it first to re-enroll.",
      );
    }
    await writeAudit(null, user.id, null, "mfa_setup_started", {});
    return jsonOk({
      secret: result.secret,
      otpauth_uri: result.otpauthUri,
      issuer: "CardioBridge",
      account: user.email,
      digits: 6,
      period_seconds: 30,
    });
  } catch (error) {
    console.error("mfa setup failed", error instanceof Error ? error.message : error);
    return jsonError(500, "server_error", "Unable to start two-factor setup right now.");
  }
}
