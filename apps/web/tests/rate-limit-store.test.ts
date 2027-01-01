import { beforeEach, describe, expect, it, vi } from "vitest";

const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }));

vi.mock("@/lib/db", () => ({ query: queryMock }));

import { peekRateLimit, recordRateLimitFailure, resetRateLimit } from "@/lib/rate-limit-store";

const POLICY = { limit: 3, windowMs: 60_000 };
const T0 = 1_700_000_000_000;

describe("Postgres rate-limit store", () => {
  beforeEach(() => {
    queryMock.mockReset();
  });

  it("maps a stored bucket into remaining allowance", async () => {
    queryMock.mockResolvedValue({ rows: [{ failure_count: 2, reset_at: new Date(T0 + 60_000) }] });
    const status = await peekRateLimit("login:account:abc", POLICY, T0);
    expect(status).toEqual({
      allowed: true,
      remaining: 1,
      retryAfterSeconds: 0,
      resetAt: T0 + 60_000,
    });
    expect(queryMock).toHaveBeenCalledWith(
      expect.stringContaining("from rate_limit_buckets where key = $1"),
      ["login:account:abc"],
    );
  });

  it("treats a missing row as a fresh window", async () => {
    queryMock.mockResolvedValue({ rows: [] });
    expect(await peekRateLimit("new-key", POLICY, T0)).toMatchObject({
      allowed: true,
      remaining: 3,
      resetAt: T0 + 60_000,
    });
  });

  it("atomically upserts and evaluates the returned counter", async () => {
    queryMock.mockResolvedValue({ rows: [{ failure_count: 4, reset_at: new Date(T0 + 55_000) }] });
    const status = await recordRateLimitFailure("login:ip:203.0.113.9", POLICY, T0);
    expect(status).toEqual({
      allowed: false,
      remaining: 0,
      retryAfterSeconds: 55,
      resetAt: T0 + 55_000,
    });
    const [sql, params] = queryMock.mock.calls[0];
    expect(sql).toContain("insert into rate_limit_buckets");
    expect(sql).toContain("on conflict (key) do update");
    expect(sql).toContain("returning failure_count, reset_at");
    expect(params).toEqual([
      "login:ip:203.0.113.9",
      new Date(T0 + 60_000),
      new Date(T0),
    ]);
  });

  it("deletes a bucket when the caller resets it", async () => {
    queryMock.mockResolvedValue({ rows: [] });
    await resetRateLimit("mfa:account:user-1");
    expect(queryMock).toHaveBeenCalledWith("delete from rate_limit_buckets where key = $1", [
      "mfa:account:user-1",
    ]);
  });
});
