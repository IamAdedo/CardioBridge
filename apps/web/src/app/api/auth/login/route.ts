import { createSession, setSessionCookie, verifyPassword } from "@/lib/auth";
import { query } from "@/lib/db";
import { readJsonBody, jsonError, jsonOk } from "@/lib/http";
import { writeAudit } from "@/lib/cases";
import { sha256Hex } from "@/lib/privacy-server";
import {
  clientIpFromRequest,
  peekRateLimit,
  recordRateLimitFailure,
  resetRateLimit,
} from "@/lib/rate-limit";
import type { SessionUser } from "@/lib/types";

interface LoginBody {
  email?: unknown;
  password?: unknown;
}

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

const LOGIN_WINDOW_MS = positiveInt(process.env.LOGIN_RATE_LIMIT_WINDOW_SECONDS, 300) * 1000;
const LOGIN_IP_POLICY = {
  limit: positiveInt(process.env.LOGIN_RATE_LIMIT_IP_MAX, 20),
  windowMs: LOGIN_WINDOW_MS,
};
const LOGIN_ACCOUNT_POLICY = {
  limit: positiveInt(process.env.LOGIN_RATE_LIMIT_ACCOUNT_MAX, 8),
  windowMs: LOGIN_WINDOW_MS,
};

export async function POST(request: Request) {
  const body = await readJsonBody<LoginBody>(request);
  if (!body || typeof body.email !== "string" || typeof body.password !== "string") {
    return jsonError(400, "invalid_request", "Email and password are required.");
  }
  const email = body.email.trim().toLowerCase();
  const password = body.password;
  if (!email || !password || email.length > 320 || password.length > 256) {
    return jsonError(400, "invalid_request", "Email and password are required.");
  }

  const ipKey = `login:ip:${clientIpFromRequest(request)}`;
  const accountKey = `login:account:${sha256Hex(email)}`;
  const ipStatus = peekRateLimit(ipKey, LOGIN_IP_POLICY);
  const accountStatus = peekRateLimit(accountKey, LOGIN_ACCOUNT_POLICY);
  if (!ipStatus.allowed || !accountStatus.allowed) {
    const retryAfter = Math.max(ipStatus.retryAfterSeconds, accountStatus.retryAfterSeconds, 1);
    await writeAudit(null, null, null, "login_rate_limited", {
      scope: !accountStatus.allowed ? "account" : "ip",
      retry_after_seconds: retryAfter,
    }).catch(() => undefined);
    return jsonError(
      429,
      "rate_limited",
      `Too many failed sign-in attempts. Try again in ${retryAfter} seconds.`,
      undefined,
      { "Retry-After": String(retryAfter) },
    );
  }

  try {
    const result = await query<{
      id: string;
      email: string;
      password_hash: string;
      full_name: string;
      role: SessionUser["role"];
      facility_code: string;
      verified_at: Date | null;
    }>(
      `select id, email, password_hash, full_name, role, facility_code, verified_at
         from users where email = $1`,
      [email],
    );
    const row = result.rows[0];
    if (!row || !verifyPassword(password, row.password_hash)) {
      recordRateLimitFailure(ipKey, LOGIN_IP_POLICY);
      recordRateLimitFailure(accountKey, LOGIN_ACCOUNT_POLICY);
      await writeAudit(null, null, null, "login_failed", { email_domain: email.split("@")[1] ?? "unknown" });
      return jsonError(401, "invalid_credentials", "Incorrect email or password.");
    }

    resetRateLimit(accountKey);
    const session = await createSession(row.id);
    await setSessionCookie(session.token, session.expiresAt);
    await writeAudit(null, row.id, null, "clinician_login", { role: row.role, facility_code: row.facility_code });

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
    console.error("login failed", error instanceof Error ? error.message : error);
    return jsonError(500, "server_error", "Unable to sign in right now. Please try again.");
  }
}
