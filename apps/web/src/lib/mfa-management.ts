import type { NextResponse } from "next/server";
import { writeAudit } from "./cases";
import { jsonError } from "./http";
import { AUTH_ACCOUNT_POLICY, AUTH_IP_POLICY } from "./mfa-config";
import { clientIpFromRequest } from "./rate-limit";
import {
  peekRateLimit,
  recordRateLimitFailure,
  resetRateLimit,
} from "./rate-limit-store";

export interface MfaRateLimitContext {
  ipKey: string;
  accountKey: string;
}

export async function beginMfaManagement(
  stage: string,
  userId: string,
  request: Request,
  rateLimitEvent: string = "mfa_rate_limited",
): Promise<{ blocked: NextResponse | null; context: MfaRateLimitContext }> {
  const ipKey = `${stage}:ip:${clientIpFromRequest(request)}`;
  const accountKey = `${stage}:account:${userId}`;
  const context = { ipKey, accountKey };
  const [ipStatus, accountStatus] = await Promise.all([
    peekRateLimit(ipKey, AUTH_IP_POLICY),
    peekRateLimit(accountKey, AUTH_ACCOUNT_POLICY),
  ]);
  if (ipStatus.allowed && accountStatus.allowed) return { blocked: null, context };

  const retryAfter = Math.max(ipStatus.retryAfterSeconds, accountStatus.retryAfterSeconds, 1);
  await writeAudit(null, userId, null, rateLimitEvent, {
    stage,
    scope: !accountStatus.allowed ? "account" : "ip",
    retry_after_seconds: retryAfter,
  }).catch(() => undefined);
  return {
    blocked: jsonError(
      429,
      "rate_limited",
      `Too many failed verification attempts. Try again in ${retryAfter} seconds.`,
      undefined,
      { "Retry-After": String(retryAfter) },
    ),
    context,
  };
}

export async function recordMfaManagementFailure(context: MfaRateLimitContext): Promise<void> {
  await Promise.all([
    recordRateLimitFailure(context.ipKey, AUTH_IP_POLICY),
    recordRateLimitFailure(context.accountKey, AUTH_ACCOUNT_POLICY),
  ]);
}

export async function resetMfaManagementLimit(context: MfaRateLimitContext): Promise<void> {
  await Promise.all([resetRateLimit(context.ipKey), resetRateLimit(context.accountKey)]);
}
