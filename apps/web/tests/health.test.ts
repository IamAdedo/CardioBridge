import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }));

vi.mock("@/lib/db", () => ({ query: queryMock }));

import { checkHealth } from "@/lib/health";

describe("health check", () => {
  const originalKey = process.env.STORAGE_ENCRYPTION_KEY;
  const originalSecret = process.env.INFERENCE_SHARED_SECRET;

  beforeEach(() => {
    queryMock.mockReset();
    process.env.STORAGE_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    process.env.INFERENCE_SHARED_SECRET = "test-inference-secret";
  });

  afterEach(() => {
    if (originalKey === undefined) delete process.env.STORAGE_ENCRYPTION_KEY;
    else process.env.STORAGE_ENCRYPTION_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.INFERENCE_SHARED_SECRET;
    else process.env.INFERENCE_SHARED_SECRET = originalSecret;
  });

  it("reports ok when the database, storage key, and inference secret are configured", async () => {
    queryMock.mockResolvedValue({ rows: [{ "?column?": 1 }] });
    const result = await checkHealth();
    expect(result.ok).toBe(true);
    expect(result.body.status).toBe("ok");
    expect(result.body.checks).toEqual({
      database: "ok",
      storage_key: "ok",
      inference_secret: "ok",
    });
    expect(queryMock).toHaveBeenCalledWith("select 1");
  });

  it("reports degraded when the database is unreachable", async () => {
    queryMock.mockRejectedValue(new Error("connection refused"));
    const result = await checkHealth();
    expect(result.ok).toBe(false);
    expect(result.body.status).toBe("degraded");
    expect(result.body.checks.database).toBe("error");
    expect(result.body.checks.storage_key).toBe("ok");
  });

  it("reports degraded when the storage key is malformed or the inference secret is missing", async () => {
    queryMock.mockResolvedValue({ rows: [] });
    process.env.STORAGE_ENCRYPTION_KEY = "not-a-valid-key";
    let result = await checkHealth();
    expect(result.ok).toBe(false);
    expect(result.body.checks.storage_key).toBe("error");

    process.env.STORAGE_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    process.env.INFERENCE_SHARED_SECRET = "   ";
    result = await checkHealth();
    expect(result.ok).toBe(false);
    expect(result.body.checks.inference_secret).toBe("error");
  });
});
