import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { webRoot } from "./load-env.mjs";

const IV_LENGTH = 12;
const TAG_LENGTH = 16;

function parseKey(raw, envName) {
  const value = (raw ?? "").trim();
  if (!value) throw new Error(`${envName} is required.`);
  if (/^[0-9a-fA-F]{64}$/.test(value)) return Buffer.from(value, "hex");
  const decoded = Buffer.from(value, "base64");
  if (decoded.length === 32) return decoded;
  throw new Error(`${envName} must be a 32-byte base64 or 64-character hex key.`);
}

function encryptWithKey(plaintext, key) {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_LENGTH });
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}

function decryptWithKey(payload, key) {
  if (payload.length <= IV_LENGTH + TAG_LENGTH) {
    throw new Error("Encrypted payload is malformed.");
  }
  const iv = payload.subarray(0, IV_LENGTH);
  const tag = payload.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH);
  const ciphertext = payload.subarray(IV_LENGTH + TAG_LENGTH);
  const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_LENGTH });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function sslConfig(url) {
  if (process.env.DATABASE_SSL === "false") return false;
  if (process.env.DATABASE_SSL === "true") return { rejectUnauthorized: false };
  if (/[?&]sslmode=require/.test(url) || url.includes("neon.tech")) {
    return { rejectUnauthorized: false };
  }
  return undefined;
}

const currentKey = parseKey(process.env.STORAGE_ENCRYPTION_KEY, "STORAGE_ENCRYPTION_KEY");
const previousKey = parseKey(
  process.env.STORAGE_ENCRYPTION_KEY_PREVIOUS,
  "STORAGE_ENCRYPTION_KEY_PREVIOUS",
);

// Returns null when the payload is already encrypted with the current key.
// Returns the new ciphertext buffer when re-encrypted from the previous key.
function rotatePayload(payload) {
  try {
    decryptWithKey(payload, currentKey);
    return null;
  } catch {
    // Not encrypted with the current key; try the previous key below.
  }
  const plaintext = decryptWithKey(payload, previousKey);
  return encryptWithKey(plaintext, currentKey);
}

async function rotateDatabase() {
  const connectionString = process.env.DATABASE_URL_DIRECT || process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL_DIRECT or DATABASE_URL must be configured (see .env.example).");
  }
  const client = new pg.Client({ connectionString, ssl: sslConfig(connectionString) });
  await client.connect();
  let imagesChanged = 0;
  let mfaChanged = 0;
  let errors = 0;
  try {
    const images = await client.query("select case_id, ciphertext from case_images");
    for (const row of images.rows) {
      try {
        const payload = Buffer.isBuffer(row.ciphertext)
          ? row.ciphertext
          : Buffer.from(row.ciphertext);
        const next = rotatePayload(payload);
        if (!next) continue;
        await client.query(
          "update case_images set ciphertext = $2 where case_id = $1",
          [row.case_id, next],
        );
        imagesChanged += 1;
      } catch (error) {
        errors += 1;
        console.error(`Failed to rotate case image ${row.case_id}: ${error.message}`);
      }
    }

    const mfa = await client.query("select user_id, secret_ciphertext from user_mfa");
    for (const row of mfa.rows) {
      try {
        const payload = Buffer.from(row.secret_ciphertext, "base64");
        const next = rotatePayload(payload);
        if (!next) continue;
        await client.query(
          `update user_mfa
              set secret_ciphertext = $2,
                  updated_at = now()
            where user_id = $1`,
          [row.user_id, next.toString("base64")],
        );
        mfaChanged += 1;
      } catch (error) {
        errors += 1;
        console.error(`Failed to rotate MFA secret for user ${row.user_id}: ${error.message}`);
      }
    }
  } finally {
    await client.end();
  }
  return { imagesChanged, mfaChanged, errors };
}

async function walkFiles(dir, results = []) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return results;
    throw error;
  }
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkFiles(fullPath, results);
    } else if (entry.isFile() && entry.name.endsWith(".enc")) {
      results.push(fullPath);
    }
  }
  return results;
}

async function rotateFilesystem() {
  const storageRoot = path.resolve(webRoot, process.env.STORAGE_DIR || ".data/storage");
  const files = await walkFiles(storageRoot);
  let filesChanged = 0;
  let errors = 0;
  for (const file of files) {
    try {
      const payload = await readFile(file);
      const next = rotatePayload(payload);
      if (!next) continue;
      await writeFile(file, next);
      filesChanged += 1;
    } catch (error) {
      errors += 1;
      console.error(`Failed to rotate storage file ${file}: ${error.message}`);
    }
  }
  return { filesChanged, errors };
}

const db = await rotateDatabase();
const fs = await rotateFilesystem();
const errors = db.errors + fs.errors;
console.log(
  `Rotated ${db.imagesChanged} database image(s), ${fs.filesChanged} filesystem image(s), ` +
    `and ${db.mfaChanged} MFA secret(s). ` +
    `${errors === 0 ? "All encrypted data now uses STORAGE_ENCRYPTION_KEY." : `${errors} item(s) failed; keep STORAGE_ENCRYPTION_KEY_PREVIOUS configured and retry.`}`,
);
if (errors > 0) process.exitCode = 1;
