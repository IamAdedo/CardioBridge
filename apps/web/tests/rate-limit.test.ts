import { beforeEach, describe, expect, it } from "vitest";
import {
  clearRateLimits,
  clientIpFromRequest,
  peekRateLimit,
  recordRateLimitFailure,
  resetRateLimit,
} from "@/lib/rate-limit";

const POLICY = { limit: 3, windowMs: 60_000 };
const T0 = 1_700_000_000_000;

describe("rate limiter", () => {
  beforeEach(() => {
    clearRateLimits();
  });

  it("allows attempts until the failure limit is reached", () => {
    expect(peekRateLimit("key", POLICY, T0)).toMatchObject({ allowed: true, remaining: 3 });

    expect(recordRateLimitFailure("key", POLICY, T0)).toMatchObject({ allowed: true, remaining: 2 });
    expect(recordRateLimitFailure("key", POLICY, T0 + 1)).toMatchObject({ allowed: true, remaining: 1 });
    expect(recordRateLimitFailure("key", POLICY, T0 + 2)).toMatchObject({
      allowed: false,
      remaining: 0,
      retryAfterSeconds: 60,
    });

    const blocked = peekRateLimit("key", POLICY, T0 + 2);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(60);
    expect(blocked.resetAt).toBe(T0 + 60_000);
  });

  it("keeps keys isolated", () => {
    recordRateLimitFailure("account-a", { limit: 1, windowMs: 60_000 }, T0);
    expect(peekRateLimit("account-a", { limit: 1, windowMs: 60_000 }, T0).allowed).toBe(false);
    expect(peekRateLimit("account-b", { limit: 1, windowMs: 60_000 }, T0).allowed).toBe(true);
  });

  it("resets after the window expires", () => {
    recordRateLimitFailure("key", { limit: 1, windowMs: 60_000 }, T0);
    expect(peekRateLimit("key", { limit: 1, windowMs: 60_000 }, T0 + 59_999).allowed).toBe(false);
    expect(peekRateLimit("key", { limit: 1, windowMs: 60_000 }, T0 + 60_000)).toMatchObject({
      allowed: true,
      remaining: 1,
    });
    expect(recordRateLimitFailure("key", { limit: 1, windowMs: 60_000 }, T0 + 60_000)).toMatchObject({
      allowed: false,
      remaining: 0,
    });
  });

  it("clears a key on successful sign-in without touching other keys", () => {
    recordRateLimitFailure("account", POLICY, T0);
    recordRateLimitFailure("other", POLICY, T0);
    resetRateLimit("account");
    expect(peekRateLimit("account", POLICY, T0).remaining).toBe(3);
    expect(peekRateLimit("other", POLICY, T0).remaining).toBe(2);
  });

  it("normalizes invalid limits and windows defensively", () => {
    expect(peekRateLimit("key", { limit: 0, windowMs: 10 }, T0)).toMatchObject({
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
