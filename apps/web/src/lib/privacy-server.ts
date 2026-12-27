import { createHash, createHmac, randomBytes } from "node:crypto";

export const MAX_UPLOAD_BYTES = 1_200_000; // 1.2 MB low-bandwidth limit

export function sha256Hex(input: Buffer | Uint8Array | string): string {
  return createHash("sha256").update(input).digest("hex");
}

export function getInferenceSecret(): string {
  const configured = process.env.INFERENCE_SHARED_SECRET;
  if (configured && configured.trim().length > 0) return configured;
  if (process.env.NODE_ENV === "production") {
    throw new Error("INFERENCE_SHARED_SECRET is not configured.");
  }
  return "dev-inference-secret-change-me";
}

/**
 * Must match services/inference/app/security.py compute_redaction_proof:
 * HMAC-SHA256(secret, "<sha256hex(image)>:<confirmedAt iso string>").
 */
export function computeRedactionProof(
  imageBytes: Buffer | Uint8Array,
  confirmedAt: string,
  secret: string = getInferenceSecret(),
): string {
  const digest = sha256Hex(imageBytes);
  return createHmac("sha256", secret).update(`${digest}:${confirmedAt}`).digest("hex");
}

export function generateOpaqueToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function hashToken(token: string): string {
  return sha256Hex(token);
}
