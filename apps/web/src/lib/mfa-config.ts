import type { RateLimitPolicy } from "./rate-limit";

export function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

export const AUTH_WINDOW_MS = positiveInt(process.env.LOGIN_RATE_LIMIT_WINDOW_SECONDS, 300) * 1000;

export const AUTH_IP_POLICY: RateLimitPolicy = {
  limit: positiveInt(process.env.LOGIN_RATE_LIMIT_IP_MAX, 20),
  windowMs: AUTH_WINDOW_MS,
};

export const AUTH_ACCOUNT_POLICY: RateLimitPolicy = {
  limit: positiveInt(process.env.LOGIN_RATE_LIMIT_ACCOUNT_MAX, 8),
  windowMs: AUTH_WINDOW_MS,
};

export const MAX_MFA_CHALLENGE_ATTEMPTS = 5;
