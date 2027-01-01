import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { query } from "./db";

const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const DATABASE_PATH_PREFIX = "db://";
const DATABASE_PATH_PATTERN = /^db:\/\/cases\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.enc$/i;

export function usesDatabaseStorage(): boolean {
  return (process.env.STORAGE_BACKEND ?? "").trim().toLowerCase() === "postgres";
}

export function isDatabaseStoragePath(relativePath: string): boolean {
  return relativePath.startsWith(DATABASE_PATH_PREFIX);
}

function caseIdFromDatabasePath(relativePath: string): string {
  const match = DATABASE_PATH_PATTERN.exec(relativePath);
  if (!match) throw new Error("Invalid storage path.");
  return match[1];
}

function getStorageRoot(): string {
  const configured = process.env.STORAGE_DIR;
  const root = configured && configured.trim().length > 0 ? configured : path.join(process.cwd(), ".data", "storage");
  return path.resolve(root);
}

function parseEncryptionKey(raw: string, envName: string): Buffer {
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, "hex");
  const decoded = Buffer.from(raw, "base64");
  if (decoded.length === 32) return decoded;
  throw new Error(`${envName} must be a 32-byte base64 or 64-character hex key.`);
}

function getEncryptionKey(): Buffer {
  const raw = (process.env.STORAGE_ENCRYPTION_KEY ?? "").trim();
  if (raw) return parseEncryptionKey(raw, "STORAGE_ENCRYPTION_KEY");
  if (process.env.NODE_ENV === "production") {
    throw new Error("STORAGE_ENCRYPTION_KEY is not configured.");
  }
  // Deterministic development-only key. Never used in production builds.
  return createHash("sha256").update("cardiobridge-dev-storage-key-change-me").digest();
}

function getDecryptionKeys(): Buffer[] {
  const keys = [getEncryptionKey()];
  const previousRaw = (process.env.STORAGE_ENCRYPTION_KEY_PREVIOUS ?? "").trim();
  if (previousRaw) {
    const previous = parseEncryptionKey(previousRaw, "STORAGE_ENCRYPTION_KEY_PREVIOUS");
    if (!keys[0].equals(previous)) keys.push(previous);
  }
  return keys;
}

export function hasValidStorageEncryptionKey(): boolean {
  try {
    getEncryptionKey();
    return true;
  } catch {
    return false;
  }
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
  let lastError: unknown;
  for (const key of getDecryptionKeys()) {
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_LENGTH });
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(
    `Unable to decrypt payload with the configured storage encryption key(s): ${
      lastError instanceof Error ? lastError.message : "authentication failed"
    }`,
  );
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
  if (usesDatabaseStorage()) {
    const relativePath = `${DATABASE_PATH_PREFIX}cases/${caseId}.enc`;
    if (!DATABASE_PATH_PATTERN.test(relativePath)) throw new Error("Invalid storage path.");
    await query(
      `insert into case_images (case_id, ciphertext) values ($1, $2)
       on conflict (case_id) do update set ciphertext = excluded.ciphertext`,
      [caseId, encryptBuffer(bytes)],
    );
    return relativePath;
  }
  const relativePath = path.posix.join("cases", `${caseId}.enc`);
  const target = resolveSafePath(relativePath);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, encryptBuffer(bytes));
  return relativePath;
}

export async function readEncryptedImage(relativePath: string): Promise<Buffer> {
  if (isDatabaseStoragePath(relativePath)) {
    const caseId = caseIdFromDatabasePath(relativePath);
    const result = await query<{ ciphertext: Buffer }>(
      "select ciphertext from case_images where case_id = $1",
      [caseId],
    );
    const row = result.rows[0];
    if (!row) throw new Error("Stored image not found.");
    return decryptBuffer(row.ciphertext);
  }
  const target = resolveSafePath(relativePath);
  const payload = await readFile(target);
  return decryptBuffer(payload);
}

export async function deleteEncryptedImage(relativePath: string): Promise<void> {
  if (isDatabaseStoragePath(relativePath)) {
    const caseId = caseIdFromDatabasePath(relativePath);
    await query("delete from case_images where case_id = $1", [caseId]);
    return;
  }
  const target = resolveSafePath(relativePath);
  try {
    await unlink(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
