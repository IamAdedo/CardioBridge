import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const { withTransactionMock } = vi.hoisted(() => ({
  withTransactionMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  query: vi.fn(),
  withTransaction: withTransactionMock,
}));

import {
  changeOwnPassword,
  PasswordChangeError,
  validatePasswordChangeInput,
} from "@/lib/account";
import { hashPassword, verifyPassword } from "@/lib/password";

const USER_ID = randomUUID();
const CURRENT_HASH = hashPassword("current-pass-123");
const CURRENT_TOKEN_HASH = "a".repeat(64);

function makeClient(passwordHash: string, otherSessionCount = 2) {
  const query = vi.fn(async (sql: string, _params?: unknown[]) => {
    if (sql.startsWith("select password_hash")) {
      return { rows: [{ password_hash: passwordHash }], rowCount: 1 };
    }
    if (sql.startsWith("delete from sessions")) {
      return { rows: [], rowCount: otherSessionCount };
    }
    return { rows: [], rowCount: 1 };
  });
  return { query };
}

describe("password change validation", () => {
  it("accepts a valid current and new password", () => {
    expect(
      validatePasswordChangeInput({
        current_password: "current-pass-123",
        new_password: "a-new-password-456",
      }),
    ).toEqual({
      ok: true,
      value: { currentPassword: "current-pass-123", newPassword: "a-new-password-456" },
    });
  });

  it("rejects missing, short, oversized, and unchanged passwords", () => {
    const base = { current_password: "current-pass-123", new_password: "a-new-password-456" };
    expect(validatePasswordChangeInput({}).ok).toBe(false);
    expect(validatePasswordChangeInput({ ...base, current_password: "" }).ok).toBe(false);
    expect(validatePasswordChangeInput({ ...base, current_password: 123 }).ok).toBe(false);
    expect(validatePasswordChangeInput({ ...base, new_password: "short" }).ok).toBe(false);
    expect(validatePasswordChangeInput({ ...base, new_password: "x".repeat(257) }).ok).toBe(false);
    expect(
      validatePasswordChangeInput({ ...base, new_password: base.current_password }).ok,
    ).toBe(false);
    expect(validatePasswordChangeInput({ ...base, current_password: "x".repeat(257) }).ok).toBe(false);
  });
});

describe("changeOwnPassword", () => {
  beforeEach(() => {
    withTransactionMock.mockReset();
  });

  it("updates the hash, keeps the current session, revokes others, and audits without passwords", async () => {
    const client = makeClient(CURRENT_HASH, 2);
    withTransactionMock.mockImplementation(async (fn: (c: typeof client) => unknown) => fn(client));

    const result = await changeOwnPassword({
      userId: USER_ID,
      currentSessionTokenHash: CURRENT_TOKEN_HASH,
      currentPassword: "current-pass-123",
      newPassword: "a-new-password-456",
    });

    expect(result).toEqual({ sessionsRevoked: 2 });
    const updateCall = client.query.mock.calls.find(([sql]) => String(sql).startsWith("update users"));
    expect(updateCall?.[1]?.[0]).toBe(USER_ID);
    const newHash = String(updateCall?.[1]?.[1]);
    expect(newHash).toMatch(/^scrypt\$/);
    expect(verifyPassword("a-new-password-456", newHash)).toBe(true);
    expect(verifyPassword("current-pass-123", newHash)).toBe(false);

    expect(client.query).toHaveBeenCalledWith(
      "delete from sessions where user_id = $1 and token_hash <> $2",
      [USER_ID, CURRENT_TOKEN_HASH],
    );
    expect(client.query).toHaveBeenCalledWith("delete from mfa_challenges where user_id = $1", [USER_ID]);
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining("insert into audit_logs"),
      expect.arrayContaining(["password_changed"]),
    );
    const auditCall = client.query.mock.calls.find(([sql]) => String(sql).includes("insert into audit_logs"));
    expect(JSON.parse(String(auditCall?.[1]?.[3]))).toEqual({ sessions_revoked: 2 });
    const callsText = JSON.stringify(client.query.mock.calls);
    expect(callsText).not.toContain("current-pass-123");
    expect(callsText).not.toContain("a-new-password-456");
  });

  it("rejects an incorrect current password without changing anything", async () => {
    const client = makeClient(CURRENT_HASH);
    withTransactionMock.mockImplementation(async (fn: (c: typeof client) => unknown) => fn(client));

    await expect(
      changeOwnPassword({
        userId: USER_ID,
        currentSessionTokenHash: CURRENT_TOKEN_HASH,
        currentPassword: "wrong-password",
        newPassword: "a-new-password-456",
      }),
    ).rejects.toBeInstanceOf(PasswordChangeError);

    await expect(
      changeOwnPassword({
        userId: USER_ID,
        currentSessionTokenHash: CURRENT_TOKEN_HASH,
        currentPassword: "wrong-password",
        newPassword: "a-new-password-456",
      }),
    ).rejects.toMatchObject({ status: 401, code: "invalid_credentials" });

    expect(client.query).not.toHaveBeenCalledWith(expect.stringContaining("update users"), expect.anything());
    expect(client.query).not.toHaveBeenCalledWith(expect.stringContaining("delete from sessions"), expect.anything());
    expect(client.query).not.toHaveBeenCalledWith(expect.stringContaining("insert into audit_logs"), expect.anything());
  });

  it("rejects disabled-account markers as current passwords", async () => {
    const client = makeClient(`disabled$${"b".repeat(32)}`);
    withTransactionMock.mockImplementation(async (fn: (c: typeof client) => unknown) => fn(client));

    await expect(
      changeOwnPassword({
        userId: USER_ID,
        currentSessionTokenHash: CURRENT_TOKEN_HASH,
        currentPassword: "current-pass-123",
        newPassword: "a-new-password-456",
      }),
    ).rejects.toMatchObject({ status: 401, code: "invalid_credentials" });
    expect(client.query).not.toHaveBeenCalledWith(expect.stringContaining("update users"), expect.anything());
  });

  it("revokes every session when no current session token is available", async () => {
    const client = makeClient(CURRENT_HASH, 3);
    withTransactionMock.mockImplementation(async (fn: (c: typeof client) => unknown) => fn(client));

    const result = await changeOwnPassword({
      userId: USER_ID,
      currentSessionTokenHash: null,
      currentPassword: "current-pass-123",
      newPassword: "a-new-password-456",
    });

    expect(result).toEqual({ sessionsRevoked: 3 });
    expect(client.query).toHaveBeenCalledWith("delete from sessions where user_id = $1", [USER_ID]);
    expect(client.query).not.toHaveBeenCalledWith(
      expect.stringContaining("token_hash <>"),
      expect.anything(),
    );
  });

  it("rejects a missing user row as invalid credentials", async () => {
    const client = {
      query: vi.fn(async () => ({ rows: [], rowCount: 0 })),
    };
    withTransactionMock.mockImplementation(async (fn: (c: typeof client) => unknown) => fn(client));

    await expect(
      changeOwnPassword({
        userId: USER_ID,
        currentSessionTokenHash: CURRENT_TOKEN_HASH,
        currentPassword: "current-pass-123",
        newPassword: "a-new-password-456",
      }),
    ).rejects.toMatchObject({ status: 401, code: "invalid_credentials" });
  });
});
