import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const { clientQueryMock, releaseMock } = vi.hoisted(() => ({
  clientQueryMock: vi.fn(),
  releaseMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getPool: () => ({
    connect: async () => ({ query: clientQueryMock, release: releaseMock }),
  }),
}));

import { verifyPurgeAuthorization } from "@/lib/purge-auth";
import { runRetentionPurge } from "@/lib/retention";

describe("retention purge", () => {
  const originalRetention = process.env.RETENTION_DAYS;

  beforeEach(() => {
    clientQueryMock.mockReset();
    releaseMock.mockReset();
    process.env.RETENTION_DAYS = "30";
  });

  afterEach(() => {
    if (originalRetention === undefined) delete process.env.RETENTION_DAYS;
    else process.env.RETENTION_DAYS = originalRetention;
  });

  it("guards the purge endpoint with CRON_SECRET", () => {
    expect(verifyPurgeAuthorization("Bearer anything", undefined)).toBe("not_configured");
    expect(verifyPurgeAuthorization(null, "secret")).toBe("unauthorized");
    expect(verifyPurgeAuthorization("Bearer wrong", "secret")).toBe("unauthorized");
    expect(verifyPurgeAuthorization("Bearer secret", "secret")).toBe("authorized");
  });

  it("purges expired database-backed cases in a transaction and logs case_purged", async () => {
    const caseId = randomUUID();
    clientQueryMock.mockImplementation(async (sql: string) => {
      if (sql.startsWith("delete from cases")) return { rows: [{ id: caseId }], rowCount: 1 };
      if (sql.includes("from cases")) {
        return {
          rows: [
            {
              id: caseId,
              facility_code: "PHC-LAG-001",
              redacted_image_path: `db://cases/${caseId}.enc`,
            },
          ],
        };
      }
      if (sql.includes("delete from sessions")) return { rowCount: 2 };
      if (sql.includes("delete from mfa_challenges")) return { rowCount: 1 };
      if (sql.includes("delete from rate_limit_buckets")) return { rowCount: 3 };
      return { rows: [], rowCount: 0 };
    });

    const result = await runRetentionPurge();
    expect(result).toEqual({
      retentionDays: 30,
      cases: 1,
      sessions: 2,
      challenges: 1,
      rateLimits: 3,
      errors: 0,
    });
    expect(clientQueryMock).toHaveBeenCalledWith("delete from case_images where case_id = $1", [
      caseId,
    ]);
    expect(clientQueryMock).toHaveBeenCalledWith(
      expect.stringContaining("insert into audit_logs"),
      [
        caseId,
        JSON.stringify({
          reason: "retention_policy",
          retention_days: 30,
          facility_code: "PHC-LAG-001",
        }),
      ],
    );
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });
});
