import { query } from "./db";
import {
  computeRateLimitStatus,
  normalizePolicy,
  type RateLimitBucket,
  type RateLimitPolicy,
  type RateLimitStatus,
} from "./rate-limit";

interface BucketRow {
  failure_count: number;
  reset_at: Date;
}

function rowToBucket(row: BucketRow | undefined): RateLimitBucket | null {
  if (!row) return null;
  return {
    count: Number(row.failure_count),
    resetAt: new Date(row.reset_at).getTime(),
  };
}

/** Inspect a key without consuming an attempt. Shared across replicas via Postgres. */
export async function peekRateLimit(
  key: string,
  policy: RateLimitPolicy,
  now = Date.now(),
): Promise<RateLimitStatus> {
  const result = await query<BucketRow>(
    "select failure_count, reset_at from rate_limit_buckets where key = $1",
    [key],
  );
  return computeRateLimitStatus(rowToBucket(result.rows[0]), policy, now);
}

/**
 * Record one failure for a key and return the resulting status.
 *
 * The upsert takes a row lock, so concurrent replicas increment the same
 * bucket without losing failures. Expired windows reset atomically.
 */
export async function recordRateLimitFailure(
  key: string,
  policy: RateLimitPolicy,
  now = Date.now(),
): Promise<RateLimitStatus> {
  const { limit, windowMs } = normalizePolicy(policy);
  const nowDate = new Date(now);
  const resetDate = new Date(now + windowMs);
  const result = await query<BucketRow>(
    `insert into rate_limit_buckets (key, failure_count, reset_at, updated_at)
     values ($1, 1, $2, $3)
     on conflict (key) do update
       set failure_count = case
             when rate_limit_buckets.reset_at <= $3 then 1
             else rate_limit_buckets.failure_count + 1
           end,
           reset_at = case
             when rate_limit_buckets.reset_at <= $3 then $2
             else rate_limit_buckets.reset_at
           end,
           updated_at = $3
     returning failure_count, reset_at`,
    [key, resetDate, nowDate],
  );
  return computeRateLimitStatus(rowToBucket(result.rows[0]), { limit, windowMs }, now);
}

/** Clear a key, e.g. after a successful sign-in or verification. */
export async function resetRateLimit(key: string): Promise<void> {
  await query("delete from rate_limit_buckets where key = $1", [key]);
}
