/**
 * Small in-process fixed-window rate limiter for brute-force protection.
 *
 * The MVP runs as a single Node host (or Docker container), so process-local
 * counters are sufficient to slow credential stuffing. Deployments with
 * multiple replicas should put a shared limiter (Redis/Upstash, gateway WAF)
 * behind the same interface.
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

interface Bucket {
  count: number;
  resetAt: number;
}

declare global {
  // eslint-disable-next-line no-var
  var __cardiobridgeRateLimits: Map<string, Bucket> | undefined;
}

const MAX_TRACKED_KEYS = 5000;

function store(): Map<string, Bucket> {
  if (!globalThis.__cardiobridgeRateLimits) {
    globalThis.__cardiobridgeRateLimits = new Map();
  }
  return globalThis.__cardiobridgeRateLimits;
}

function normalizePolicy(policy: RateLimitPolicy): { limit: number; windowMs: number } {
  return {
    limit: Math.max(1, Math.floor(policy.limit)),
    windowMs: Math.max(1000, Math.floor(policy.windowMs)),
  };
}

/** Inspect a key without consuming an attempt. */
export function peekRateLimit(key: string, policy: RateLimitPolicy, now = Date.now()): RateLimitStatus {
  const { limit, windowMs } = normalizePolicy(policy);
  const bucket = store().get(key);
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

/** Record one failure for a key and return the resulting status. */
export function recordRateLimitFailure(
  key: string,
  policy: RateLimitPolicy,
  now = Date.now(),
): RateLimitStatus {
  const { limit, windowMs } = normalizePolicy(policy);
  const map = store();
  let bucket = map.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + windowMs };
    map.set(key, bucket);
  }
  bucket.count += 1;

  if (map.size > MAX_TRACKED_KEYS) {
    for (const [entryKey, entry] of map) {
      if (entry.resetAt <= now) map.delete(entryKey);
    }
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

/** Clear a key, e.g. after a successful sign-in. */
export function resetRateLimit(key: string): void {
  store().delete(key);
}

/** Test helper: drop all buckets. */
export function clearRateLimits(): void {
  store().clear();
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
