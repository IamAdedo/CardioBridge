import { describe, expect, it } from "vitest";
import {
  clientIpFromRequest,
  computeRateLimitStatus,
  normalizePolicy,
} from "@/lib/rate-limit";

const POLICY = { limit: 3, windowMs: 60_000 };
const T0 = 1_700_000_000_000;

describe("rate limiter window math", () => {
  it("allows attempts until the failure limit is reached", () => {
    expect(computeRateLimitStatus(null, POLICY, T0)).toMatchObject({
      allowed: true,
      remaining: 3,
      resetAt: T0 + 60_000,
    });
    expect(computeRateLimitStatus({ count: 1, resetAt: T0 + 60_000 }, POLICY, T0)).toMatchObject({
      allowed: true,
      remaining: 2,
      resetAt: T0 + 60_000,
    });
    expect(computeRateLimitStatus({ count: 2, resetAt: T0 + 60_000 }, POLICY, T0)).toMatchObject({
      allowed: true,
      remaining: 1,
    });
    expect(computeRateLimitStatus({ count: 3, resetAt: T0 + 60_000 }, POLICY, T0)).toMatchObject({
      allowed: false,
      remaining: 0,
      retryAfterSeconds: 60,
      resetAt: T0 + 60_000,
    });
  });

  it("rounds Retry-After up to whole seconds", () => {
    expect(
      computeRateLimitStatus({ count: 3, resetAt: T0 + 59_001 }, POLICY, T0).retryAfterSeconds,
    ).toBe(60);
    expect(
      computeRateLimitStatus({ count: 3, resetAt: T0 + 1 }, POLICY, T0).retryAfterSeconds,
    ).toBe(1);
  });

  it("treats a missing or expired window as empty", () => {
    expect(computeRateLimitStatus({ count: 3, resetAt: T0 }, POLICY, T0)).toMatchObject({
      allowed: true,
      remaining: 3,
      resetAt: T0 + 60_000,
    });
    expect(computeRateLimitStatus({ count: 3, resetAt: T0 - 1 }, POLICY, T0)).toMatchObject({
      allowed: true,
      remaining: 3,
    });
  });

  it("normalizes invalid limits and windows defensively", () => {
    expect(normalizePolicy({ limit: 0, windowMs: 10 })).toEqual({ limit: 1, windowMs: 1000 });
    expect(computeRateLimitStatus(null, { limit: 0, windowMs: 10 }, T0)).toMatchObject({
      allowed: true,
      remaining: 1,
      resetAt: T0 + 1000,
    });
  });
});

describe("clientIpFromRequest", () => {
  it("uses the first X-Forwarded-For hop", () => {
    const request = new Request("http://localhost/api/auth/login", {
      headers: { "x-forwarded-for": "203.0.113.9, 10.0.0.2", "x-real-ip": "10.0.0.2" },
    });
    expect(clientIpFromRequest(request)).toBe("203.0.113.9");
  });

  it("falls back to x-real-ip and cf-connecting-ip", () => {
    expect(
      clientIpFromRequest(
        new Request("http://localhost/", { headers: { "x-real-ip": "198.51.100.4" } }),
      ),
    ).toBe("198.51.100.4");
    expect(
      clientIpFromRequest(
        new Request("http://localhost/", { headers: { "cf-connecting-ip": "198.51.100.7" } }),
      ),
    ).toBe("198.51.100.7");
  });

  it("returns a stable fallback when no address headers exist", () => {
    expect(clientIpFromRequest(new Request("http://localhost/"))).toBe("unknown");
  });
});
