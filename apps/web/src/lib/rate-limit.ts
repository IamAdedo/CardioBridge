/**
 * Fixed-window rate-limit primitives shared by brute-force protection.
 *
 * The counters themselves live in Postgres (`rate_limit_buckets`) so every web
 * replica enforces the same budget. This module holds the pure window math and
 * request-address helper so it can be unit-tested without a database.
 */

export interface RateLimitPolicy {
  /** Maximum failures allowed inside the window before blocking. */
  limit: number;
  windowMs: number;
}

export interface RateLimitStatus {
  allowed: boolean;
  remaining: number;
  /** Seconds until the window resets (>= 1 when blocked). */
  retryAfterSeconds: number;
  resetAt: number;
}

export interface RateLimitBucket {
  count: number;
  resetAt: number;
}

export function normalizePolicy(policy: RateLimitPolicy): { limit: number; windowMs: number } {
  return {
    limit: Math.max(1, Math.floor(policy.limit)),
    windowMs: Math.max(1000, Math.floor(policy.windowMs)),
  };
}

/**
 * Evaluate a stored bucket for the current instant. A missing or expired
 * bucket is treated as empty with a fresh window starting at `now`.
 */
export function computeRateLimitStatus(
  bucket: RateLimitBucket | null | undefined,
  policy: RateLimitPolicy,
  now = Date.now(),
): RateLimitStatus {
  const { limit, windowMs } = normalizePolicy(policy);
  if (!bucket || bucket.resetAt <= now) {
    return { allowed: true, remaining: limit, retryAfterSeconds: 0, resetAt: now + windowMs };
  }
  if (bucket.count >= limit) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
      resetAt: bucket.resetAt,
    };
  }
  return {
    allowed: true,
    remaining: limit - bucket.count,
    retryAfterSeconds: 0,
    resetAt: bucket.resetAt,
  };
}

/**
 * Best-effort client address for rate-limit keying. Deploy behind a proxy that
 * overwrites X-Forwarded-For / X-Real-IP; direct clients cannot set these on a
 * trusted reverse proxy.
 */
export function clientIpFromRequest(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first.slice(0, 128);
  }
  const direct = request.headers.get("cf-connecting-ip") || request.headers.get("x-real-ip");
  if (direct && direct.trim()) return direct.trim().slice(0, 128);
  return "unknown";
}
