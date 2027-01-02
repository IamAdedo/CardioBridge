import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const { queryMock, withTransactionMock } = vi.hoisted(() => ({
  queryMock: vi.fn(),
  withTransactionMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  query: queryMock,
  withTransaction: withTransactionMock,
}));

import {
  listUserSessions,
  revokeOtherUserSessions,
  revokeUserSession,
} from "@/lib/sessions";

const USER_ID = randomUUID();
const CURRENT_TOKEN_HASH = "a".repeat(64);
const CURRENT_SESSION_ID = randomUUID();
const OTHER_SESSION_ID = randomUUID();

function auditCalls(client: { query: ReturnType<typeof vi.fn> }) {
  return client.query.mock.calls.filter(([sql]) => String(sql).includes("insert into audit_logs"));
}

describe("listUserSessions", () => {
  beforeEach(() => {
    queryMock.mockReset();
  });

  it("lists active sessions for the user and flags the current one", async () => {
    const createdAt = new Date("2027-01-01T10:00:00.000Z");
    const expiresAt = new Date("2027-01-08T10:00:00.000Z");
    queryMock.mockResolvedValue({
      rows: [
        {
          id: CURRENT_SESSION_ID,
          token_hash: CURRENT_TOKEN_HASH,
          created_at: createdAt,
          expires_at: expiresAt,
        },
        {
          id: OTHER_SESSION_ID,
          token_hash: "b".repeat(64),
          created_at: new Date("2027-01-01T09:00:00.000Z"),
          expires_at: expiresAt,
        },
      ],
    });

    const sessions = await listUserSessions(USER_ID, CURRENT_TOKEN_HASH);

    expect(sessions).toEqual([
      {
        id: CURRENT_SESSION_ID,
        created_at: createdAt.toISOString(),
        expires_at: expiresAt.toISOString(),
        current: true,
      },
      {
        id: OTHER_SESSION_ID,
        created_at: "2027-01-01T09:00:00.000Z",
        expires_at: expiresAt.toISOString(),
        current: false,
      },
    ]);
    const [sql, params] = queryMock.mock.calls[0];
    expect(String(sql)).toContain("expires_at > now()");
    expect(params).toEqual([USER_ID]);
  });
});

describe("revokeOtherUserSessions", () => {
  beforeEach(() => {
    withTransactionMock.mockReset();
  });

  it("revokes all other active sessions and records a de-identified audit event", async () => {
    const client = {
      query: vi.fn(async (sql: string) => {
        if (sql.startsWith("delete from sessions")) {
          return { rows: [{ id: OTHER_SESSION_ID }], rowCount: 2 };
        }
        return { rows: [], rowCount: 1 };
      }),
    };
    withTransactionMock.mockImplementation(async (fn: (c: typeof client) => unknown) => fn(client));

    const revoked = await revokeOtherUserSessions(USER_ID, CURRENT_TOKEN_HASH);

    expect(revoked).toBe(2);
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining("token_hash <> $2"),
      [USER_ID, CURRENT_TOKEN_HASH],
    );
    const audits = auditCalls(client);
    expect(audits).toHaveLength(1);
    expect(audits[0][1]?.[1]).toBe(USER_ID);
    expect(audits[0][1]?.[2]).toBe("sessions_revoked");
    expect(JSON.parse(String(audits[0][1]?.[3]))).toEqual({
      scope: "others",
      revoked_count: 2,
    });
  });

  it("does not audit when there are no other active sessions", async () => {
    const client = {
      query: vi.fn(async () => ({ rows: [], rowCount: 0 })),
    };
    withTransactionMock.mockImplementation(async (fn: (c: typeof client) => unknown) => fn(client));

    const revoked = await revokeOtherUserSessions(USER_ID, CURRENT_TOKEN_HASH);

    expect(revoked).toBe(0);
    expect(auditCalls(client)).toHaveLength(0);
  });
});

describe("revokeUserSession", () => {
  beforeEach(() => {
    withTransactionMock.mockReset();
  });

  it("rejects malformed session ids without opening a transaction", async () => {
    await expect(revokeUserSession(USER_ID, "not-a-uuid", CURRENT_TOKEN_HASH)).resolves.toBe("not_found");
    expect(withTransactionMock).not.toHaveBeenCalled();
  });

  it("revokes another session owned by the user and records an audit event", async () => {
    const client = {
      query: vi.fn(async (sql: string) => {
        if (sql.startsWith("delete from sessions")) {
          return { rows: [{ id: OTHER_SESSION_ID }], rowCount: 1 };
        }
        return { rows: [], rowCount: 1 };
      }),
    };
    withTransactionMock.mockImplementation(async (fn: (c: typeof client) => unknown) => fn(client));

    await expect(revokeUserSession(USER_ID, OTHER_SESSION_ID, CURRENT_TOKEN_HASH)).resolves.toBe("revoked");

    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining("id = $1 and user_id = $2 and token_hash <> $3"),
      [OTHER_SESSION_ID, USER_ID, CURRENT_TOKEN_HASH],
    );
    const audits = auditCalls(client);
    expect(audits).toHaveLength(1);
    expect(audits[0][1]?.[1]).toBe(USER_ID);
    expect(audits[0][1]?.[2]).toBe("session_revoked");
    expect(JSON.parse(String(audits[0][1]?.[3]))).toEqual({ scope: "single" });
  });

  it("refuses to revoke the current session through the single-session endpoint", async () => {
    const client = {
      query: vi.fn(async (sql: string) => {
        if (sql.startsWith("delete from sessions")) return { rows: [], rowCount: 0 };
        if (sql.startsWith("select id from sessions")) {
          return { rows: [{ id: CURRENT_SESSION_ID }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }),
    };
    withTransactionMock.mockImplementation(async (fn: (c: typeof client) => unknown) => fn(client));

    await expect(revokeUserSession(USER_ID, CURRENT_SESSION_ID, CURRENT_TOKEN_HASH)).resolves.toBe("current");
    expect(auditCalls(client)).toHaveLength(0);
  });

  it("returns not_found for another user's session or an already revoked session", async () => {
    const client = {
      query: vi.fn(async () => ({ rows: [], rowCount: 0 })),
    };
    withTransactionMock.mockImplementation(async (fn: (c: typeof client) => unknown) => fn(client));

    await expect(revokeUserSession(USER_ID, randomUUID(), CURRENT_TOKEN_HASH)).resolves.toBe("not_found");
    expect(auditCalls(client)).toHaveLength(0);
  });
});
