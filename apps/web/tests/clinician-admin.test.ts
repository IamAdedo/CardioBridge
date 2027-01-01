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
  applyClinicianAdminAction,
  ClinicianAdminError,
  createClinician,
  listClinicians,
} from "@/lib/clinicians";
import {
  validateClinicianAdminAction,
  validateNewClinicianInput,
} from "@/lib/clinician-rules";
import type { SessionUser } from "@/lib/types";

const ADMIN: SessionUser = {
  id: randomUUID(),
  email: "admin@clinic.org",
  full_name: "Facility Admin",
  role: "admin",
  facility_code: "PHC-LAG-001",
  verified_at: null,
};

const DOCTOR: SessionUser = {
  ...ADMIN,
  id: randomUUID(),
  email: "doctor@clinic.org",
  role: "junior_doctor",
};

function makeClient(target: { id: string; role: string } | null) {
  const query = vi.fn(async (sql: string, _params?: unknown[]) => {
    if (sql.startsWith("select id, role")) {
      return { rows: target ? [target] : [], rowCount: target ? 1 : 0 };
    }
    return { rows: [], rowCount: 1 };
  });
  return { query };
}

describe("clinician admin validation", () => {
  it("normalizes valid new-clinician input", () => {
    const result = validateNewClinicianInput({
      email: "  Doctor@Clinic.ORG ",
      full_name: "  Dr.   Ada Okafor ",
      role: "admin",
      password: "longenough123",
    });
    expect(result).toEqual({
      ok: true,
      value: {
        email: "doctor@clinic.org",
        full_name: "Dr. Ada Okafor",
        role: "admin",
        password: "longenough123",
      },
    });
  });

  it("rejects invalid emails, names, roles, and passwords", () => {
    const base = {
      email: "doctor@clinic.org",
      full_name: "Dr. Ada Okafor",
      role: "junior_doctor",
      password: "longenough123",
    };
    expect(validateNewClinicianInput({ ...base, email: "not-an-email" }).ok).toBe(false);
    expect(validateNewClinicianInput({ ...base, full_name: "A" }).ok).toBe(false);
    expect(validateNewClinicianInput({ ...base, role: "superuser" }).ok).toBe(false);
    expect(validateNewClinicianInput({ ...base, password: "short" }).ok).toBe(false);
    expect(validateNewClinicianInput({ ...base, password: "x".repeat(257) }).ok).toBe(false);
    expect(validateNewClinicianInput({ ...base, email: 42 }).ok).toBe(false);
  });

  it("validates admin actions and requires a strong password for set_password", () => {
    expect(validateClinicianAdminAction({ action: "disable" })).toEqual({
      ok: true,
      value: { action: "disable", password: null },
    });
    expect(validateClinicianAdminAction({ action: "reset_mfa", password: "ignored" })).toEqual({
      ok: true,
      value: { action: "reset_mfa", password: null },
    });
    expect(validateClinicianAdminAction({ action: "set_password" }).ok).toBe(false);
    expect(validateClinicianAdminAction({ action: "set_password", password: "short" }).ok).toBe(false);
    expect(validateClinicianAdminAction({ action: "set_password", password: "longenough123" })).toEqual({
      ok: true,
      value: { action: "set_password", password: "longenough123" },
    });
    expect(validateClinicianAdminAction({ action: "delete" }).ok).toBe(false);
  });
});

describe("clinician admin service", () => {
  beforeEach(() => {
    queryMock.mockReset();
    withTransactionMock.mockReset();
  });

  it("maps facility-scoped clinician summaries", async () => {
    const createdAt = new Date("2027-01-01T00:00:00.000Z");
    queryMock.mockResolvedValue({
      rows: [
        {
          id: randomUUID(),
          email: "doctor@clinic.org",
          full_name: "Dr. Ada Okafor",
          role: "junior_doctor",
          facility_code: "PHC-LAG-001",
          created_at: createdAt,
          disabled: false,
          mfa_enabled: true,
          active_sessions: 2,
        },
      ],
    });
    const list = await listClinicians("PHC-LAG-001");
    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining("where u.facility_code = $1"), [
      "PHC-LAG-001",
    ]);
    expect(list).toEqual([
      expect.objectContaining({
        email: "doctor@clinic.org",
        created_at: "2027-01-01T00:00:00.000Z",
        mfa_enabled: true,
        active_sessions: 2,
      }),
    ]);
  });

  it("rejects non-admin callers before touching the database", async () => {
    await expect(
      createClinician(DOCTOR, {
        email: "new@clinic.org",
        full_name: "Dr. New",
        role: "nurse",
        password: "longenough123",
      }),
    ).rejects.toMatchObject({ status: 403, code: "forbidden" });
    await expect(applyClinicianAdminAction(DOCTOR, randomUUID(), { action: "disable" })).rejects.toMatchObject({
      status: 403,
      code: "forbidden",
    });
    expect(withTransactionMock).not.toHaveBeenCalled();
  });

  it("creates a clinician in the admin's facility and audits it without storing the password", async () => {
    const createdId = randomUUID();
    const client = makeClient(null);
    client.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.startsWith("insert into users")) {
        expect(params?.[0]).toBe("new@clinic.org");
        expect(params?.[2]).toBe("Dr. New");
        expect(params?.[3]).toBe("nurse");
        expect(params?.[4]).toBe("PHC-LAG-001");
        expect(String(params?.[1])).toMatch(/^scrypt\$/);
        return {
          rows: [
            {
              id: createdId,
              email: "new@clinic.org",
              full_name: "Dr. New",
              role: "nurse",
              facility_code: "PHC-LAG-001",
              created_at: new Date("2027-01-01T00:00:00.000Z"),
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 1 };
    });
    withTransactionMock.mockImplementation(async (fn: (c: typeof client) => unknown) => fn(client));

    const created = await createClinician(ADMIN, {
      email: "new@clinic.org",
      full_name: "Dr. New",
      role: "nurse",
      password: "temporary-pass-123",
    });
    expect(created).toMatchObject({
      id: createdId,
      email: "new@clinic.org",
      facility_code: "PHC-LAG-001",
      disabled: false,
      mfa_enabled: false,
    });
    expect(JSON.stringify(client.query.mock.calls)).not.toContain("temporary-pass-123");
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining("insert into audit_logs"),
      expect.arrayContaining(["clinician_created"]),
    );
  });

  it("maps duplicate email errors to a 409 conflict", async () => {
    withTransactionMock.mockRejectedValue({ code: "23505" });
    await expect(
      createClinician(ADMIN, {
        email: "doctor@clinic.org",
        full_name: "Dr. Ada",
        role: "junior_doctor",
        password: "longenough123",
      }),
    ).rejects.toMatchObject({ status: 409, code: "email_taken" });
  });

  it("forbids administrators from changing their own account via the admin action route", async () => {
    await expect(
      applyClinicianAdminAction(ADMIN, ADMIN.id, { action: "disable" }),
    ).rejects.toMatchObject({ status: 400, code: "self_action_forbidden" });
    expect(withTransactionMock).not.toHaveBeenCalled();
  });

  it("scopes target lookup to the administrator's facility", async () => {
    const targetId = randomUUID();
    const client = makeClient(null);
    withTransactionMock.mockImplementation(async (fn: (c: typeof client) => unknown) => fn(client));

    await expect(
      applyClinicianAdminAction(ADMIN, targetId, { action: "disable" }),
    ).rejects.toMatchObject({ status: 404, code: "not_found" });
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining("where id = $1 and facility_code = $2"),
      [targetId, "PHC-LAG-001"],
    );
    expect(client.query).not.toHaveBeenCalledWith(
      expect.stringContaining("update users"),
      expect.anything(),
    );
  });

  it("sets a password, revokes sessions/challenges, and audits without exposing the password", async () => {
    const targetId = randomUUID();
    const client = makeClient({ id: targetId, role: "junior_doctor" });
    withTransactionMock.mockImplementation(async (fn: (c: typeof client) => unknown) => fn(client));

    await expect(
      applyClinicianAdminAction(ADMIN, targetId, {
        action: "set_password",
        password: "temporary-pass-123",
      }),
    ).resolves.toEqual({ id: targetId, action: "set_password" });

    const updateCall = client.query.mock.calls.find(([sql]) => String(sql).startsWith("update users"));
    expect(updateCall?.[1]?.[0]).toBe(targetId);
    expect(String(updateCall?.[1]?.[1])).toMatch(/^scrypt\$/);
    expect(client.query).toHaveBeenCalledWith("delete from sessions where user_id = $1", [targetId]);
    expect(client.query).toHaveBeenCalledWith("delete from mfa_challenges where user_id = $1", [targetId]);
    expect(JSON.stringify(client.query.mock.calls)).not.toContain("temporary-pass-123");
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining("insert into audit_logs"),
      expect.arrayContaining(["clinician_password_reset"]),
    );
  });

  it("disables an account with a non-matching password marker and audits the action", async () => {
    const targetId = randomUUID();
    const client = makeClient({ id: targetId, role: "nurse" });
    withTransactionMock.mockImplementation(async (fn: (c: typeof client) => unknown) => fn(client));

    await expect(
      applyClinicianAdminAction(ADMIN, targetId, { action: "disable" }),
    ).resolves.toEqual({ id: targetId, action: "disable" });

    const updateCall = client.query.mock.calls.find(([sql]) => String(sql).startsWith("update users"));
    expect(String(updateCall?.[1]?.[1])).toMatch(/^disabled\$/);
    expect(client.query).toHaveBeenCalledWith("delete from sessions where user_id = $1", [targetId]);
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining("insert into audit_logs"),
      expect.arrayContaining(["clinician_disabled"]),
    );
  });

  it("resets MFA enrollment, recovery codes, challenges, and sessions", async () => {
    const targetId = randomUUID();
    const client = makeClient({ id: targetId, role: "consultant_cardiologist" });
    withTransactionMock.mockImplementation(async (fn: (c: typeof client) => unknown) => fn(client));

    await expect(
      applyClinicianAdminAction(ADMIN, targetId, { action: "reset_mfa" }),
    ).resolves.toEqual({ id: targetId, action: "reset_mfa" });

    expect(client.query).toHaveBeenCalledWith("delete from mfa_backup_codes where user_id = $1", [targetId]);
    expect(client.query).toHaveBeenCalledWith("delete from mfa_challenges where user_id = $1", [targetId]);
    expect(client.query).toHaveBeenCalledWith("delete from user_mfa where user_id = $1", [targetId]);
    expect(client.query).toHaveBeenCalledWith("delete from sessions where user_id = $1", [targetId]);
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining("insert into audit_logs"),
      expect.arrayContaining(["clinician_mfa_reset"]),
    );
  });

  it("rejects malformed identifiers and unknown actions", async () => {
    await expect(
      applyClinicianAdminAction(ADMIN, "not-a-uuid", { action: "disable" }),
    ).rejects.toBeInstanceOf(ClinicianAdminError);
    await expect(
      applyClinicianAdminAction(ADMIN, randomUUID(), { action: "explode" }),
    ).rejects.toMatchObject({ status: 400, code: "invalid_request" });
    expect(withTransactionMock).not.toHaveBeenCalled();
  });
});
