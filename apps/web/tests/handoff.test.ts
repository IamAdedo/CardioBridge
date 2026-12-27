import { describe, expect, it, vi } from "vitest";
import {
  classifyHandoff,
  handoffDenialStatus,
  resolveHandoffAccess,
  resolveHandoffImage,
  type HandoffRecord,
} from "@/lib/handoff";

const NOW = new Date("2026-03-01T12:00:00.000Z");

function record(overrides: Partial<HandoffRecord> = {}): HandoffRecord {
  return {
    id: "link-1",
    caseId: "case-1",
    expiresAt: new Date("2026-03-01T12:00:01.000Z"),
    revokedAt: null,
    caseStatus: "signed_off",
    imagePath: "cases/case-1.enc",
    imageMimeType: "image/webp",
    ...overrides,
  };
}

describe("classifyHandoff", () => {
  it("returns not_found when no record exists", () => {
    expect(classifyHandoff(null, NOW)).toBe("not_found");
  });

  it("classifies active links strictly before expiry", () => {
    expect(classifyHandoff(record(), NOW)).toBe("active");
  });

  it("treats expires_at exactly equal to now as expired", () => {
    expect(classifyHandoff(record({ expiresAt: NOW }), NOW)).toBe("expired");
    expect(classifyHandoff(record({ expiresAt: NOW.toISOString() }), NOW)).toBe("expired");
  });

  it("classifies revoked links as revoked even before expiry", () => {
    expect(classifyHandoff(record({ revokedAt: "2026-03-01T11:00:00.000Z" }), NOW)).toBe("revoked");
  });

  it("hides links whose case is not signed off (zero data exposure)", () => {
    expect(classifyHandoff(record({ caseStatus: "awaiting_review" }), NOW)).toBe("not_found");
  });

  it("hides links with an unparseable expiry", () => {
    expect(classifyHandoff(record({ expiresAt: "not-a-date" }), NOW)).toBe("not_found");
  });

  it("maps denial states to 404 or 410", () => {
    expect(handoffDenialStatus("not_found")).toBe(404);
    expect(handoffDenialStatus("expired")).toBe(410);
    expect(handoffDenialStatus("revoked")).toBe(410);
  });
});

describe("Invariant 3 — handoff guard runs before storage access", () => {
  it("returns 404 for an unknown token without invoking onActive", async () => {
    const onActive = vi.fn(async () => "SECRET_BYTES");
    const resolution = await resolveHandoffAccess("hash", {
      findByTokenHash: async () => null,
      now: NOW,
      onActive,
    });
    expect(resolution).toEqual({ status: 404, reason: "not_found" });
    expect(onActive).not.toHaveBeenCalled();
  });

  it("returns 410 for expired, revoked, and unsigned cases with zero storage reads", async () => {
    const cases: HandoffRecord[] = [
      record({ expiresAt: "2026-03-01T11:59:59.000Z" }),
      record({ revokedAt: "2026-03-01T11:00:00.000Z" }),
      record({ caseStatus: "awaiting_review" }),
    ];
    const expected = [
      { status: 410, reason: "expired" },
      { status: 410, reason: "revoked" },
      { status: 404, reason: "not_found" },
    ];

    for (let i = 0; i < cases.length; i++) {
      const onActive = vi.fn(async () => "SECRET_BYTES");
      const resolution = await resolveHandoffAccess("hash", {
        findByTokenHash: async () => cases[i],
        now: NOW,
        onActive,
      });
      expect(resolution).toEqual(expected[i]);
      expect(onActive).not.toHaveBeenCalled();
    }
  });

  it("never calls readImage for denied links via resolveHandoffImage", async () => {
    const readImage = vi.fn(async () => Buffer.from("SECRET_IMAGE_BYTES"));
    const denied = await Promise.all(
      [
        record({ expiresAt: "2026-03-01T11:00:00.000Z" }),
        record({ revokedAt: "2026-03-01T11:00:00.000Z" }),
        record({ caseStatus: "awaiting_review" }),
        null,
      ].map((recordOrNull) =>
        resolveHandoffImage("hash", {
          findByTokenHash: async () => recordOrNull,
          readImage,
          now: NOW,
        }),
      ),
    );

    expect(denied.map((d) => (d.status === 200 ? 200 : d.status))).toEqual([410, 410, 404, 404]);
    for (const resolution of denied) {
      if (resolution.status !== 200) {
        expect("bytes" in resolution).toBe(false);
        expect(resolution.reason).toBeDefined();
      }
    }
    expect(readImage).not.toHaveBeenCalled();
  });

  it("serves image bytes only for an active link", async () => {
    const payload = Buffer.from("REDACTED_ECG_BYTES");
    const readImage = vi.fn(async () => payload);
    const resolution = await resolveHandoffImage("hash", {
      findByTokenHash: async () => record(),
      readImage,
      now: NOW,
    });
    expect(resolution.status).toBe(200);
    if (resolution.status === 200) {
      expect(resolution.bytes).toEqual(payload);
      expect(resolution.mimeType).toBe("image/webp");
      expect(resolution.record.caseId).toBe("case-1");
    }
    expect(readImage).toHaveBeenCalledTimes(1);
    expect(readImage).toHaveBeenCalledWith("cases/case-1.enc");
  });

  it("hashes the token before lookup (raw token never reaches the DB)", async () => {
    const lookup = vi.fn(async () => null);
    await resolveHandoffAccess("sha256-of-token", { findByTokenHash: lookup, now: NOW, onActive: vi.fn() });
    expect(lookup).toHaveBeenCalledWith("sha256-of-token");
  });
});
