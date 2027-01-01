import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }));

vi.mock("@/lib/db", () => ({ query: queryMock }));

import {
  decryptBuffer,
  deleteEncryptedImage,
  encryptBuffer,
  isDatabaseStoragePath,
  readEncryptedImage,
  storeEncryptedImage,
} from "@/lib/storage";

describe("encrypted storage", () => {
  const originalBackend = process.env.STORAGE_BACKEND;
  const originalKey = process.env.STORAGE_ENCRYPTION_KEY;
  const originalPreviousKey = process.env.STORAGE_ENCRYPTION_KEY_PREVIOUS;

  beforeEach(() => {
    queryMock.mockReset();
    process.env.STORAGE_BACKEND = "postgres";
    process.env.STORAGE_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
    delete process.env.STORAGE_ENCRYPTION_KEY_PREVIOUS;
  });

  afterEach(() => {
    if (originalBackend === undefined) delete process.env.STORAGE_BACKEND;
    else process.env.STORAGE_BACKEND = originalBackend;
    if (originalKey === undefined) delete process.env.STORAGE_ENCRYPTION_KEY;
    else process.env.STORAGE_ENCRYPTION_KEY = originalKey;
    if (originalPreviousKey === undefined) delete process.env.STORAGE_ENCRYPTION_KEY_PREVIOUS;
    else process.env.STORAGE_ENCRYPTION_KEY_PREVIOUS = originalPreviousKey;
  });

  it("stores AES-256-GCM ciphertext in Postgres when STORAGE_BACKEND=postgres", async () => {
    const caseId = randomUUID();
    const plaintext = Buffer.from("redacted-ecg-bytes");
    queryMock.mockResolvedValue({ rows: [] });

    const path = await storeEncryptedImage(caseId, plaintext);
    expect(path).toBe(`db://cases/${caseId}.enc`);
    expect(isDatabaseStoragePath(path)).toBe(true);
    expect(queryMock).toHaveBeenCalledTimes(1);
    const [sql, params] = queryMock.mock.calls[0];
    expect(sql).toContain("insert into case_images");
    expect(params[0]).toBe(caseId);
    const ciphertext = params[1] as Buffer;
    expect(ciphertext.subarray(0, 12).length).toBe(12);
    expect(ciphertext.includes(plaintext)).toBe(false);
  });

  it("reads and decrypts database-backed ciphertext by case id", async () => {
    const caseId = randomUUID();
    const plaintext = Buffer.from("round-trip-ecg");
    queryMock.mockResolvedValueOnce({ rows: [] });
    const path = await storeEncryptedImage(caseId, plaintext);
    const stored = queryMock.mock.calls[0][1][1] as Buffer;

    queryMock.mockResolvedValueOnce({ rows: [{ ciphertext: stored }] });
    const decoded = await readEncryptedImage(path);
    expect(decoded.equals(plaintext)).toBe(true);
    expect(queryMock).toHaveBeenLastCalledWith(
      "select ciphertext from case_images where case_id = $1",
      [caseId],
    );
  });

  it("rejects malformed database storage paths and missing rows", async () => {
    await expect(readEncryptedImage("db://cases/not-a-uuid.enc")).rejects.toThrow("Invalid storage path.");
    queryMock.mockResolvedValue({ rows: [] });
    await expect(readEncryptedImage(`db://cases/${randomUUID()}.enc`)).rejects.toThrow(
      "Stored image not found.",
    );
  });

  it("deletes database-backed images", async () => {
    const caseId = randomUUID();
    queryMock.mockResolvedValue({ rows: [] });
    await deleteEncryptedImage(`db://cases/${caseId}.enc`);
    expect(queryMock).toHaveBeenCalledWith("delete from case_images where case_id = $1", [caseId]);
  });

  it("decrypts with the previous key during key rotation and encrypts with the current key", () => {
    const oldKey = Buffer.alloc(32, 3).toString("base64");
    const newKey = Buffer.alloc(32, 9).toString("base64");
    const plaintext = Buffer.from("rotate-me");

    process.env.STORAGE_ENCRYPTION_KEY = oldKey;
    delete process.env.STORAGE_ENCRYPTION_KEY_PREVIOUS;
    const oldCiphertext = encryptBuffer(plaintext);

    process.env.STORAGE_ENCRYPTION_KEY = newKey;
    process.env.STORAGE_ENCRYPTION_KEY_PREVIOUS = oldKey;
    expect(decryptBuffer(oldCiphertext).equals(plaintext)).toBe(true);

    const newCiphertext = encryptBuffer(plaintext);
    delete process.env.STORAGE_ENCRYPTION_KEY_PREVIOUS;
    expect(decryptBuffer(newCiphertext).equals(plaintext)).toBe(true);
    expect(() => decryptBuffer(oldCiphertext)).toThrow("Unable to decrypt payload");
  });
});
