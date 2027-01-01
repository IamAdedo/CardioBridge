import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  base32Decode,
  base32Encode,
  buildOtpauthUri,
  decryptMfaSecret,
  encryptMfaSecret,
  formatSecretForDisplay,
  generateBackupCodes,
  generateTotpSecret,
  hashBackupCode,
  hotp,
  normalizeBackupCode,
  totp,
  verifyTotp,
} from "@/lib/mfa";

const RFC_SECRET_ASCII = "12345678901234567890";
const RFC_SECRET_BASE32 = base32Encode(Buffer.from(RFC_SECRET_ASCII, "ascii"));
const T0 = 1_700_000_000_000;

describe("base32", () => {
  it("round-trips arbitrary bytes", () => {
    const bytes = Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x00, 0x42, 0xff]);
    const encoded = base32Encode(bytes);
    expect(encoded).toMatch(/^[A-Z2-7]+$/);
    expect(base32Decode(encoded).equals(bytes)).toBe(true);
  });

  it("decodes a known vector ignoring case and separators", () => {
    const expected = Buffer.concat([Buffer.from("Hello!", "ascii"), Buffer.from([0xde, 0xad, 0xbe, 0xef])]);
    expect(base32Decode("jbsw-y3dp ehpk3pxp").equals(expected)).toBe(true);
  });

  it("rejects invalid characters", () => {
    expect(() => base32Decode("NOT-BASE32-1")).toThrow();
  });

  it("generates 160-bit secrets", () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(secret).length).toBe(20);
    expect(generateTotpSecret()).not.toBe(secret);
  });
});

describe("TOTP (RFC 6238 vectors)", () => {
  it("matches the reference SHA-1 8-digit vectors", () => {
    expect(RFC_SECRET_BASE32).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(hotp(Buffer.from(RFC_SECRET_ASCII, "ascii"), 1, 8)).toBe("94287082");
    expect(totp(RFC_SECRET_BASE32, 59_000, 30, 8)).toBe("94287082");
    expect(totp(RFC_SECRET_BASE32, 1_111_111_109_000, 30, 8)).toBe("07081804");
    expect(totp(RFC_SECRET_BASE32, 1_111_111_111_000, 30, 8)).toBe("14050471");
    expect(totp(RFC_SECRET_BASE32, 1_234_567_890_000, 30, 8)).toBe("89005924");
    expect(totp(RFC_SECRET_BASE32, 2_000_000_000_000, 30, 8)).toBe("69279037");
    expect(totp(RFC_SECRET_BASE32, 20_000_000_000_000, 30, 8)).toBe("65353130");
  });

  it("produces 6-digit codes by default", () => {
    const code = totp(RFC_SECRET_BASE32, 59_000);
    expect(code).toMatch(/^\d{6}$/);
    expect(totp(RFC_SECRET_BASE32, 59_000)).toBe(code);
    expect(totp(RFC_SECRET_BASE32, 89_000)).not.toBe(code);
  });
});

describe("verifyTotp", () => {
  const secret = generateTotpSecret();
  const now = T0;
  const currentStep = Math.floor(now / 1000 / 30);

  it("accepts the current code and +/- one step of drift", () => {
    expect(verifyTotp(secret, totp(secret, now), { now })).toMatchObject({ valid: true, step: currentStep, delta: 0 });
    expect(verifyTotp(secret, totp(secret, now - 30_000), { now })).toMatchObject({ valid: true, delta: -1 });
    expect(verifyTotp(secret, totp(secret, now + 30_000), { now })).toMatchObject({ valid: true, delta: 1 });
  });

  it("rejects stale codes, malformed input, and the wrong secret", () => {
    expect(verifyTotp(secret, totp(secret, now - 60_000), { now }).valid).toBe(false);
    expect(verifyTotp(secret, totp(secret, now + 60_000), { now }).valid).toBe(false);
    expect(verifyTotp(secret, "", { now }).valid).toBe(false);
    expect(verifyTotp(secret, "abcdef", { now }).valid).toBe(false);
    expect(verifyTotp(secret, "12345", { now }).valid).toBe(false);
    expect(verifyTotp(generateTotpSecret(), totp(secret, now), { now }).valid).toBe(false);
  });

  it("ignores spaces and hyphens in entered codes", () => {
    const code = totp(secret, now);
    const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;
    expect(verifyTotp(secret, spaced, { now }).valid).toBe(true);
  });

  it("blocks replay of the same or older time-step", () => {
    const code = totp(secret, now);
    expect(verifyTotp(secret, code, { now, lastUsedStep: currentStep })).toMatchObject({
      valid: false,
      replayed: true,
    });
    expect(verifyTotp(secret, code, { now, lastUsedStep: currentStep - 1 }).valid).toBe(true);
    const previousCode = totp(secret, now - 30_000);
    expect(verifyTotp(secret, previousCode, { now, lastUsedStep: currentStep - 1 })).toMatchObject({
      valid: false,
      replayed: true,
    });
  });
});

describe("backup codes", () => {
  it("generates ten unique formatted recovery codes", () => {
    const codes = generateBackupCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) {
      expect(code).toMatch(/^[A-Z2-7]{4}-[A-Z2-7]{4}$/);
    }
  });

  it("normalizes separators and casing consistently", () => {
    expect(normalizeBackupCode(" abcd-efgh ")).toBe("ABCDEFGH");
    expect(normalizeBackupCode("ABCD EFGH")).toBe("ABCDEFGH");
    expect(hashBackupCode("abcd-efgh")).toBe(hashBackupCode("ABCD EFGH"));
    expect(hashBackupCode("abcd-efgh")).not.toBe(hashBackupCode("abcd-efgi"));
    expect(hashBackupCode("abcd-efgh")).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("otpauth URI and secret display", () => {
  it("builds a standards-compatible otpauth URI", () => {
    const uri = buildOtpauthUri({ secret: "JBSWY3DPEHPK3PXP", email: "doctor@example.ng" });
    expect(uri.startsWith("otpauth://totp/CardioBridge:doctor%40example.ng?")).toBe(true);
    const url = new URL(uri);
    expect(url.protocol).toBe("otpauth:");
    expect(url.searchParams.get("secret")).toBe("JBSWY3DPEHPK3PXP");
    expect(url.searchParams.get("issuer")).toBe("CardioBridge");
    expect(url.searchParams.get("algorithm")).toBe("SHA1");
    expect(url.searchParams.get("digits")).toBe("6");
    expect(url.searchParams.get("period")).toBe("30");
  });

  it("groups the secret for manual entry", () => {
    expect(formatSecretForDisplay("jbswy3dpehpk3pxp")).toBe("JBSW Y3DP EHPK 3PXP");
  });
});

describe("secret encryption at rest", () => {
  const previousKey = process.env.STORAGE_ENCRYPTION_KEY;

  beforeAll(() => {
    process.env.STORAGE_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
  });

  afterAll(() => {
    if (previousKey === undefined) delete process.env.STORAGE_ENCRYPTION_KEY;
    else process.env.STORAGE_ENCRYPTION_KEY = previousKey;
  });

  it("round-trips a TOTP secret with authenticated encryption", () => {
    const secret = generateTotpSecret();
    const first = encryptMfaSecret(secret);
    const second = encryptMfaSecret(secret);
    expect(first).not.toBe(secret);
    expect(first).not.toBe(second);
    expect(decryptMfaSecret(first)).toBe(secret);
    expect(decryptMfaSecret(second)).toBe(secret);
  });

  it("rejects tampered ciphertext", () => {
    const encrypted = encryptMfaSecret("JBSWY3DPEHPK3PXP");
    const raw = Buffer.from(encrypted, "base64");
    raw[raw.length - 1] ^= 0xff;
    expect(() => decryptMfaSecret(raw.toString("base64"))).toThrow();
  });
});
