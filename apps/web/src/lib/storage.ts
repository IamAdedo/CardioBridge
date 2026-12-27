import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

const IV_LENGTH = 12;
const TAG_LENGTH = 16;

function getStorageRoot(): string {
  const configured = process.env.STORAGE_DIR;
  const root = configured && configured.trim().length > 0 ? configured : path.join(process.cwd(), ".data", "storage");
  return path.resolve(root);
}

function getEncryptionKey(): Buffer {
  const raw = (process.env.STORAGE_ENCRYPTION_KEY ?? "").trim();
  if (raw) {
    if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, "hex");
    const decoded = Buffer.from(raw, "base64");
    if (decoded.length === 32) return decoded;
    throw new Error("STORAGE_ENCRYPTION_KEY must be a 32-byte base64 or 64-character hex key.");
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("STORAGE_ENCRYPTION_KEY is not configured.");
  }
  // Deterministic development-only key. Never used in production builds.
  return createHash("sha256").update("cardiobridge-dev-storage-key-change-me").digest();
}

export function encryptBuffer(plaintext: Buffer): Buffer {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", getEncryptionKey(), iv, { authTagLength: TAG_LENGTH });
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]);
}

export function decryptBuffer(payload: Buffer): Buffer {
  if (payload.length <= IV_LENGTH + TAG_LENGTH) {
    throw new Error("Encrypted payload is malformed.");
  }
  const iv = payload.subarray(0, IV_LENGTH);
  const tag = payload.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH);
  const ciphertext = payload.subarray(IV_LENGTH + TAG_LENGTH);
  const decipher = createDecipheriv("aes-256-gcm", getEncryptionKey(), iv, { authTagLength: TAG_LENGTH });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function resolveSafePath(relativePath: string): string {
  if (!relativePath || path.isAbsolute(relativePath)) {
    throw new Error("Invalid storage path.");
  }
  const root = getStorageRoot();
  const resolved = path.resolve(root, relativePath);
  if (!resolved.startsWith(root + path.sep)) {
    throw new Error("Storage path escapes the storage root.");
  }
  return resolved;
}

export async function storeEncryptedImage(caseId: string, bytes: Buffer): Promise<string> {
  const relativePath = path.posix.join("cases", `${caseId}.enc`);
  const target = resolveSafePath(relativePath);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, encryptBuffer(bytes));
  return relativePath;
}

export async function readEncryptedImage(relativePath: string): Promise<Buffer> {
  const target = resolveSafePath(relativePath);
  const payload = await readFile(target);
  return decryptBuffer(payload);
}

export async function deleteEncryptedImage(relativePath: string): Promise<void> {
  const target = resolveSafePath(relativePath);
  try {
    await unlink(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
