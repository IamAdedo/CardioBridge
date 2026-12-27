import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  MAX_UPLOAD_BYTES,
  computeRedactionProof,
  generateOpaqueToken,
  hashToken,
  sha256Hex,
} from "@/lib/privacy-server";

// Cross-language vector generated with services/inference/app/security.py
// compute_redaction_proof(KNOWN_IMAGE, KNOWN_TS, "unit-test-secret").
const KNOWN_IMAGE = Buffer.from("cardiobridge-known-test-image-bytes\x00\x01\x02", "latin1");
const KNOWN_TS = "2026-01-15T10:30:00.000Z";
const KNOWN_PROOF = "851667e634e348f41284ed008c8bfd1ddb41524738aa9018b0b81402c98140ea";
const KNOWN_OTHER_SECRET_PROOF = "013a94c858a346038c98e35b5bca5381db838d1a9ce824697180c4c1f13749cf";

describe("redaction proof contract (shared with FastAPI)", () => {
  it("matches the Python-computed HMAC vector byte for byte", () => {
    expect(computeRedactionProof(KNOWN_IMAGE, KNOWN_TS, "unit-test-secret")).toBe(KNOWN_PROOF);
  });

  it("changes when the secret, bytes, or confirmation timestamp changes", () => {
    expect(computeRedactionProof(KNOWN_IMAGE, KNOWN_TS, "another-secret")).toBe(KNOWN_OTHER_SECRET_PROOF);

    const tampered = Buffer.from(KNOWN_IMAGE);
    tampered[tampered.length - 1] ^= 0xff;
    expect(computeRedactionProof(tampered, KNOWN_TS, "unit-test-secret")).not.toBe(KNOWN_PROOF);
    expect(computeRedactionProof(KNOWN_IMAGE, "2026-01-15T10:30:01.000Z", "unit-test-secret")).not.toBe(
      KNOWN_PROOF,
    );
  });

  it("computes lowercase hex HMAC-SHA256 of sha256(bytes):timestamp", () => {
    const proof = computeRedactionProof(KNOWN_IMAGE, KNOWN_TS, "unit-test-secret");
    expect(proof).toMatch(/^[0-9a-f]{64}$/);
    const expectedDigest = createHash("sha256").update(KNOWN_IMAGE).digest("hex");
    expect(sha256Hex(KNOWN_IMAGE)).toBe(expectedDigest);
  });

  it("keeps the 1.2 MB low-bandwidth upload limit", () => {
    expect(MAX_UPLOAD_BYTES).toBe(1_200_000);
  });
});

describe("handoff tokens", () => {
  it("generates opaque URL-safe tokens and stores only a SHA-256 hash", () => {
    const token = generateOpaqueToken(32);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const hash = hashToken(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(token);
    expect(hashToken(token)).toBe(hash);
    expect(generateOpaqueToken(32)).not.toBe(token);
  });
});
