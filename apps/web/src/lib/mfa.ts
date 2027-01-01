import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { decryptBuffer, encryptBuffer } from "./storage";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const DEFAULT_STEP_SECONDS = 30;
const DEFAULT_DIGITS = 6;
const DEFAULT_WINDOW = 1;

export interface TotpVerifyOptions {
  now?: number;
  stepSeconds?: number;
  digits?: number;
  window?: number;
  /** Highest TOTP time-step already accepted for this account (replay protection). */
  lastUsedStep?: number | null;
}

export interface TotpVerifyResult {
  valid: boolean;
  step?: number;
  delta?: number;
  replayed?: boolean;
}

export function base32Encode(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
      value &= bits === 0 ? 0 : (1 << bits) - 1;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(input: string): Buffer {
  const cleaned = input.toUpperCase().replace(/[\s=-]/g, "");
  if (!cleaned) return Buffer.alloc(0);
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of cleaned) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index < 0) throw new Error("Invalid base32 character.");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
      value &= bits === 0 ? 0 : (1 << bits) - 1;
    }
  }
  return Buffer.from(bytes);
}

/** Generate a 160-bit TOTP secret (RFC 4226 recommended length). */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function hotp(secret: Buffer | string, counter: number, digits = DEFAULT_DIGITS): string {
  const key = typeof secret === "string" ? base32Decode(secret) : secret;
  if (key.length === 0) throw new Error("TOTP secret is empty.");
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", key).update(counterBuffer).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    (digest[offset + 1] << 16) |
    (digest[offset + 2] << 8) |
    digest[offset + 3];
  const code = binary % 10 ** digits;
  return String(code).padStart(digits, "0");
}

export function totp(
  secretBase32: string,
  nowMs = Date.now(),
  stepSeconds = DEFAULT_STEP_SECONDS,
  digits = DEFAULT_DIGITS,
): string {
  const step = Math.floor(nowMs / 1000 / stepSeconds);
  return hotp(secretBase32, step, digits);
}

function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/**
 * Verify a TOTP code allowing +/- one time-step of clock drift. When
 * `lastUsedStep` is supplied, codes at or before that step are rejected so a
 * captured code cannot be replayed.
 */
export function verifyTotp(secretBase32: string, code: string, options: TotpVerifyOptions = {}): TotpVerifyResult {
  const digits = options.digits ?? DEFAULT_DIGITS;
  const stepSeconds = options.stepSeconds ?? DEFAULT_STEP_SECONDS;
  const window = options.window ?? DEFAULT_WINDOW;
  const now = options.now ?? Date.now();
  const cleaned = code.replace(/[\s-]/g, "");
  if (!new RegExp(`^\\d{${digits}}$`).test(cleaned)) return { valid: false };

  const nowStep = Math.floor(now / 1000 / stepSeconds);
  for (let delta = -window; delta <= window; delta += 1) {
    const step = nowStep + delta;
    if (step < 0) continue;
    const expected = hotp(secretBase32, step, digits);
    if (!constantTimeEquals(cleaned, expected)) continue;
    if (options.lastUsedStep != null && step <= options.lastUsedStep) {
      return { valid: false, replayed: true, step };
    }
    return { valid: true, step, delta };
  }
  return { valid: false };
}

export function generateBackupCodes(count = 10): string[] {
  const codes = new Set<string>();
  let guard = 0;
  while (codes.size < count && guard < count * 4) {
    guard += 1;
    const raw = base32Encode(randomBytes(5)); // 8 chars / 40 bits
    codes.add(`${raw.slice(0, 4)}-${raw.slice(4, 8)}`);
  }
  return [...codes];
}

export function normalizeBackupCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function hashBackupCode(code: string): string {
  return createHash("sha256").update(normalizeBackupCode(code)).digest("hex");
}

export function buildOtpauthUri(options: {
  secret: string;
  email: string;
  issuer?: string;
  digits?: number;
  periodSeconds?: number;
}): string {
  const issuer = options.issuer ?? "CardioBridge";
  const digits = options.digits ?? DEFAULT_DIGITS;
  const period = options.periodSeconds ?? DEFAULT_STEP_SECONDS;
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(options.email)}`;
  const params = new URLSearchParams({
    secret: options.secret,
    issuer,
    algorithm: "SHA1",
    digits: String(digits),
    period: String(period),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

export function encryptMfaSecret(secret: string): string {
  return encryptBuffer(Buffer.from(secret, "utf8")).toString("base64");
}

export function decryptMfaSecret(payload: string): string {
  return decryptBuffer(Buffer.from(payload, "base64")).toString("utf8");
}

export function formatSecretForDisplay(secret: string): string {
  const cleaned = secret.toUpperCase().replace(/\s+/g, "");
  return cleaned.match(/.{1,4}/g)?.join(" ") ?? cleaned;
}
