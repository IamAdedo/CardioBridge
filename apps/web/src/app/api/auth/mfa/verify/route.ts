import { createSession, setSessionCookie } from "@/lib/auth";
import { writeAudit } from "@/lib/cases";
import { jsonError, jsonOk, readJsonBody } from "@/lib/http";
import {
  AUTH_ACCOUNT_POLICY as ACCOUNT_POLICY,
  AUTH_IP_POLICY as IP_POLICY,
  MAX_MFA_CHALLENGE_ATTEMPTS,
} from "@/lib/mfa-config";
import {
  consumeMfaChallenge,
  getMfaChallenge,
  getUserForSession,
  recordMfaChallengeFailure,
  verifySecondFactor,
} from "@/lib/mfa-server";
import { clientIpFromRequest } from "@/lib/rate-limit";
import {
  peekRateLimit,
  recordRateLimitFailure,
  resetRateLimit,
} from "@/lib/rate-limit-store";
import type { SessionUser } from "@/lib/types";

interface VerifyBody {
  challenge_token?: unknown;
  code?: unknown;
}

export async function POST(request: Request) {
  const body = await readJsonBody<VerifyBody>(request);
  if (!body || typeof body.challenge_token !== "string" || typeof body.code !== "string") {
    return jsonError(400, "invalid_request", "Verification code is required.");
  }
  const token = body.challenge_token.trim();
  const code = body.code.trim();
  if (!token || !code || token.length > 256 || code.length > 64) {
    return jsonError(400, "invalid_request", "Verification code is required.");
  }

  const ipKey = `mfa:ip:${clientIpFromRequest(request)}`;

  try {
    const challenge = await getMfaChallenge(token);
    if (!challenge) {
      return jsonError(401, "mfa_challenge_invalid", "Verification session expired. Sign in again.");
    }

    const accountKey = `mfa:account:${challenge.userId}`;
    const [ipStatus, accountStatus] = await Promise.all([
      peekRateLimit(ipKey, IP_POLICY),
      peekRateLimit(accountKey, ACCOUNT_POLICY),
    ]);
    if (!ipStatus.allowed || !accountStatus.allowed) {
      const retryAfter = Math.max(ipStatus.retryAfterSeconds, accountStatus.retryAfterSeconds, 1);
      await writeAudit(null, challenge.userId, null, "login_rate_limited", {
        scope: !accountStatus.allowed ? "account" : "ip",
        stage: "mfa",
        retry_after_seconds: retryAfter,
      }).catch(() => undefined);
      return jsonError(
        429,
        "rate_limited",
        `Too many failed verification attempts. Try again in ${retryAfter} seconds.`,
        undefined,
        { "Retry-After": String(retryAfter) },
      );
    }

    if (challenge.attempts >= MAX_MFA_CHALLENGE_ATTEMPTS) {
      await consumeMfaChallenge(challenge.id).catch(() => undefined);
      return jsonError(401, "mfa_challenge_invalid", "Too many verification attempts. Sign in again.");
    }

    const result = await verifySecondFactor(challenge.userId, code);
    if (!result.ok) {
      const attempts = await recordMfaChallengeFailure(challenge.id);
      await Promise.all([
        recordRateLimitFailure(ipKey, IP_POLICY),
        recordRateLimitFailure(accountKey, ACCOUNT_POLICY),
      ]);
      if (attempts >= MAX_MFA_CHALLENGE_ATTEMPTS) {
        await consumeMfaChallenge(challenge.id).catch(() => undefined);
      }
      await writeAudit(null, challenge.userId, null, "mfa_failed", {
        reason: result.reason,
        attempts,
      });
      if (result.reason === "replayed") {
        return jsonError(
          401,
          "code_replayed",
          "This verification code was already used. Wait for the next code and try again.",
        );
      }
      return jsonError(401, "invalid_code", "Incorrect verification code.");
    }

    const consumed = await consumeMfaChallenge(challenge.id);
    if (!consumed) {
      return jsonError(401, "mfa_challenge_invalid", "Verification session expired. Sign in again.");
    }

    const row = await getUserForSession(challenge.userId);
    if (!row) {
      return jsonError(401, "mfa_challenge_invalid", "Verification session expired. Sign in again.");
    }

    await Promise.all([resetRateLimit(accountKey), resetRateLimit(ipKey)]);
    const session = await createSession(row.id);
    await setSessionCookie(session.token, session.expiresAt);
    await writeAudit(null, row.id, null, "mfa_verified", { method: result.method });
    await writeAudit(null, row.id, null, "clinician_login", {
      role: row.role,
      facility_code: row.facility_code,
      mfa: true,
      method: result.method,
    });

    const user: SessionUser = {
      id: row.id,
      email: row.email,
      full_name: row.full_name,
      role: row.role,
      facility_code: row.facility_code,
      verified_at: row.verified_at ? new Date(row.verified_at).toISOString() : null,
    };
    return jsonOk({ user });
  } catch (error) {
    console.error("mfa verify failed", error instanceof Error ? error.message : error);
    return jsonError(500, "server_error", "Unable to verify right now. Please try again.");
  }
}
