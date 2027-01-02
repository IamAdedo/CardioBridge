import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }));

vi.mock("@/lib/db", () => ({ query: queryMock }));

import {
  AUDIT_EXPORT_MAX_ROWS,
  AuditError,
  auditEventsToCsv,
  exportFacilityAuditEvents,
  listCaseAuditEvents,
  listFacilityAuditEvents,
  validateAuditQuery,
} from "@/lib/audit";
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
  full_name: "Dr. Ada Okafor",
  role: "junior_doctor",
};

describe("audit query validation", () => {
  it("applies safe defaults", () => {
    expect(validateAuditQuery({})).toEqual({
      ok: true,
      value: { eventType: null, before: null, limit: 50 },
    });
    expect(validateAuditQuery({ event_type: "", before: "", limit: "" })).toEqual({
      ok: true,
      value: { eventType: null, before: null, limit: 50 },
    });
  });

  it("accepts valid filters, cursors, and page sizes", () => {
    expect(
      validateAuditQuery({ event_type: " case_signed_off ", before: " 12345 ", limit: "200" }),
    ).toEqual({
      ok: true,
      value: { eventType: "case_signed_off", before: "12345", limit: 200 },
    });
    expect(validateAuditQuery({ limit: 1 })).toEqual({
      ok: true,
      value: { eventType: null, before: null, limit: 1 },
    });
  });

  it("rejects malformed event types, cursors, and limits", () => {
    expect(validateAuditQuery({ event_type: "Case Signed Off" }).ok).toBe(false);
    expect(validateAuditQuery({ event_type: "case-signed-off" }).ok).toBe(false);
    expect(validateAuditQuery({ event_type: "a".repeat(65) }).ok).toBe(false);
    expect(validateAuditQuery({ event_type: 42 }).ok).toBe(false);

    expect(validateAuditQuery({ before: "0" }).ok).toBe(false);
    expect(validateAuditQuery({ before: "-1" }).ok).toBe(false);
    expect(validateAuditQuery({ before: "abc" }).ok).toBe(false);
    expect(validateAuditQuery({ before: "9223372036854775808" }).ok).toBe(false);
    expect(validateAuditQuery({ before: "1".repeat(20) }).ok).toBe(false);

    expect(validateAuditQuery({ limit: "0" }).ok).toBe(false);
    expect(validateAuditQuery({ limit: "201" }).ok).toBe(false);
    expect(validateAuditQuery({ limit: "1.5" }).ok).toBe(false);
    expect(validateAuditQuery({ limit: "abc" }).ok).toBe(false);
    expect(validateAuditQuery({ limit: 2.5 }).ok).toBe(false);
    expect(validateAuditQuery({ limit: {} }).ok).toBe(false);
  });
});

describe("listFacilityAuditEvents", () => {
  beforeEach(() => {
    queryMock.mockReset();
  });

  it("rejects non-admin callers before querying the database", async () => {
    await expect(listFacilityAuditEvents(DOCTOR, {})).rejects.toMatchObject({
      status: 403,
      code: "forbidden",
    });
    expect(queryMock).not.toHaveBeenCalled();
  });

  it("scopes to the admin facility and returns a keyset page with mapped fields", async () => {
    const createdAt = new Date("2027-01-01T10:00:00.000Z");
    queryMock.mockResolvedValue({
      rows: [
        {
          id: "102",
          case_id: randomUUID(),
          actor_id: ADMIN.id,
          actor_name: "Facility Admin",
          actor_role: "admin",
          event_type: "case_signed_off",
          metadata: { overrides: 2 },
          created_at: createdAt,
        },
        {
          id: "101",
          case_id: null,
          actor_id: null,
          actor_name: null,
          actor_role: null,
          event_type: "case_signed_off",
          metadata: null,
          created_at: createdAt,
        },
        {
          id: "100",
          case_id: null,
          actor_id: null,
          actor_name: null,
          actor_role: null,
          event_type: "case_signed_off",
          metadata: {},
          created_at: createdAt,
        },
      ],
      rowCount: 3,
    });

    const page = await listFacilityAuditEvents(ADMIN, {
      event_type: "case_signed_off",
      before: "900",
      limit: "2",
    });

    const [sql, params] = queryMock.mock.calls[0];
    expect(String(sql)).toContain(
      "coalesce(c.facility_code, u.facility_code, a.metadata->>'facility_code') = $1",
    );
    expect(String(sql)).toContain("($3::bigint is null or a.id < $3)");
    expect(String(sql)).toContain("order by a.id desc");
    expect(params).toEqual(["PHC-LAG-001", "case_signed_off", "900", 3]);

    expect(page.events).toHaveLength(2);
    expect(page.events[0]).toMatchObject({
      id: "102",
      actor_name: "Facility Admin",
      actor_role: "admin",
      event_type: "case_signed_off",
      metadata: { overrides: 2 },
      created_at: createdAt.toISOString(),
    });
    expect(page.events[1].metadata).toEqual({});
    expect(page.next_before).toBe("101");
  });

  it("returns no cursor when the page is the last page", async () => {
    queryMock.mockResolvedValue({
      rows: [
        {
          id: "52",
          case_id: null,
          actor_id: ADMIN.id,
          actor_name: "Facility Admin",
          actor_role: "admin",
          event_type: "clinician_login",
          metadata: {},
          created_at: new Date("2027-01-01T10:00:00.000Z"),
        },
      ],
      rowCount: 1,
    });

    const page = await listFacilityAuditEvents(ADMIN, {});
    expect(page.events).toHaveLength(1);
    expect(page.next_before).toBeNull();
  });

  it("rejects invalid query parameters after the admin check", async () => {
    await expect(
      listFacilityAuditEvents(ADMIN, { event_type: "Bad Type" }),
    ).rejects.toBeInstanceOf(AuditError);
    await expect(
      listFacilityAuditEvents(ADMIN, { limit: "999" }),
    ).rejects.toMatchObject({ status: 400, code: "invalid_request" });
    expect(queryMock).not.toHaveBeenCalled();
  });
});

describe("exportFacilityAuditEvents", () => {
  beforeEach(() => {
    queryMock.mockReset();
  });

  it("rejects non-admin callers before querying the database", async () => {
    await expect(exportFacilityAuditEvents(DOCTOR, {})).rejects.toMatchObject({
      status: 403,
      code: "forbidden",
    });
    expect(queryMock).not.toHaveBeenCalled();
  });

  it("rejects invalid event filters", async () => {
    await expect(
      exportFacilityAuditEvents(ADMIN, { event_type: "Bad Type" }),
    ).rejects.toMatchObject({ status: 400, code: "invalid_request" });
    expect(queryMock).not.toHaveBeenCalled();
  });

  it("scopes to the admin facility and returns events with a truncation flag", async () => {
    const createdAt = new Date("2027-01-02T09:00:00.000Z");
    const rows = Array.from({ length: AUDIT_EXPORT_MAX_ROWS + 1 }, (_, index) => ({
      id: String(AUDIT_EXPORT_MAX_ROWS + 1 - index),
      case_id: null,
      actor_id: ADMIN.id,
      actor_name: "Facility Admin",
      actor_role: "admin",
      event_type: "clinician_login",
      metadata: {},
      created_at: createdAt,
    }));
    queryMock.mockResolvedValue({ rows, rowCount: rows.length });

    const result = await exportFacilityAuditEvents(ADMIN, { event_type: " clinician_login " });

    const [sql, params] = queryMock.mock.calls[0];
    expect(String(sql)).toContain(
      "coalesce(c.facility_code, u.facility_code, a.metadata->>'facility_code') = $1",
    );
    expect(String(sql)).toContain("order by a.id desc");
    expect(String(sql)).toContain("limit $3");
    expect(params).toEqual(["PHC-LAG-001", "clinician_login", AUDIT_EXPORT_MAX_ROWS + 1]);
    expect(result.truncated).toBe(true);
    expect(result.events).toHaveLength(AUDIT_EXPORT_MAX_ROWS);
    expect(result.events[0]).toMatchObject({
      id: String(AUDIT_EXPORT_MAX_ROWS + 1),
      event_type: "clinician_login",
      created_at: createdAt.toISOString(),
    });
  });

  it("reports truncated false when all matching events fit", async () => {
    queryMock.mockResolvedValue({
      rows: [
        {
          id: "7",
          case_id: null,
          actor_id: ADMIN.id,
          actor_name: "Facility Admin",
          actor_role: "admin",
          event_type: "audit_exported",
          metadata: null,
          created_at: new Date("2027-01-02T09:00:00.000Z"),
        },
      ],
      rowCount: 1,
    });

    const result = await exportFacilityAuditEvents(ADMIN, {});
    expect(result.truncated).toBe(false);
    expect(result.events).toHaveLength(1);
    expect(result.events[0].metadata).toEqual({});
  });
});

describe("auditEventsToCsv", () => {
  it("writes a header even when there are no events", () => {
    expect(auditEventsToCsv([])).toBe(
      '"id","created_at","event_type","case_id","actor_id","actor_name","actor_role","metadata"\r\n',
    );
  });

  it("serializes fields with RFC 4180 quoting and metadata JSON", () => {
    const csv = auditEventsToCsv([
      {
        id: "12",
        case_id: "case-1",
        actor_id: "actor-1",
        actor_name: 'Dr. "Ada", Okafor',
        actor_role: "junior_doctor",
        event_type: "case_signed_off",
        metadata: { note: 'comma, quote " and newline\nend', count: 2 },
        created_at: "2027-01-02T09:00:00.000Z",
      },
    ]);
    const lines = csv.split("\r\n").filter(Boolean);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('"Dr. ""Ada"", Okafor"');
    expect(lines[1]).toContain('"{""note"":""comma, quote \\"" and newline\\nend"",""count"":2}"');
  });

  it("neutralizes spreadsheet formula triggers in cells", () => {
    const base = {
      case_id: null,
      actor_id: null,
      actor_role: null,
      event_type: "clinician_login",
      metadata: { plus: "+1+1", minus: "-2+3", at: "@SUM(A1)" },
      created_at: "2027-01-02T09:00:00.000Z",
    };
    const csv = auditEventsToCsv([
      {
        ...base,
        id: "1",
        actor_name: '=HYPERLINK("http://evil.example")',
      },
      { ...base, id: "2", actor_name: "+CMD()" },
      { ...base, id: "3", actor_name: "-2+3" },
      { ...base, id: "4", actor_name: "@SUM(A1)" },
    ]);
    expect(csv).toContain('"\'=HYPERLINK(""http://evil.example"")"');
    expect(csv).toContain('"\'+CMD()"');
    expect(csv).toContain('"\'-2+3"');
    expect(csv).toContain('"\'@SUM(A1)"');
    expect(csv).toContain('""plus"":""+1+1""');
    expect(csv).not.toContain(',"=HYPERLINK');
    expect(csv).not.toContain(',"@SUM(A1)",');
  });
});

describe("listCaseAuditEvents", () => {
  beforeEach(() => {
    queryMock.mockReset();
  });

  it("rejects malformed case ids and query parameters before querying", async () => {
    await expect(listCaseAuditEvents("not-a-case", {})).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    });
    await expect(
      listCaseAuditEvents(randomUUID(), { event_type: "Bad Type" }),
    ).rejects.toMatchObject({ status: 400, code: "invalid_request" });
    await expect(
      listCaseAuditEvents(randomUUID(), { before: "0" }),
    ).rejects.toMatchObject({ status: 400, code: "invalid_request" });
    await expect(
      listCaseAuditEvents(randomUUID(), { limit: "201" }),
    ).rejects.toMatchObject({ status: 400, code: "invalid_request" });
    expect(queryMock).not.toHaveBeenCalled();
  });

  it("scopes to the case, supports filters, and returns a keyset page", async () => {
    const caseId = randomUUID();
    const createdAt = new Date("2027-01-02T09:00:00.000Z");
    queryMock.mockResolvedValue({
      rows: [
        {
          id: "44",
          case_id: caseId,
          actor_id: null,
          actor_name: null,
          actor_role: null,
          event_type: "handoff_viewed",
          metadata: { link_id: randomUUID() },
          created_at: createdAt,
        },
        {
          id: "43",
          case_id: caseId,
          actor_id: DOCTOR.id,
          actor_name: "Dr. Ada Okafor",
          actor_role: "junior_doctor",
          event_type: "case_signed_off",
          metadata: { override_count: 0 },
          created_at: createdAt,
        },
        {
          id: "42",
          case_id: caseId,
          actor_id: DOCTOR.id,
          actor_name: "Dr. Ada Okafor",
          actor_role: "junior_doctor",
          event_type: "case_created",
          metadata: {},
          created_at: createdAt,
        },
      ],
      rowCount: 3,
    });

    const page = await listCaseAuditEvents(caseId, {
      event_type: "case_signed_off",
      before: "100",
      limit: "2",
    });

    const [sql, params] = queryMock.mock.calls[0];
    expect(String(sql)).toContain("where a.case_id = $1");
    expect(String(sql)).toContain("($2::text is null or a.event_type = $2)");
    expect(String(sql)).toContain("($3::bigint is null or a.id < $3)");
    expect(String(sql)).toContain("order by a.id desc");
    expect(String(sql)).not.toContain("coalesce(c.facility_code");
    expect(params).toEqual([caseId, "case_signed_off", "100", 3]);

    expect(page.events).toHaveLength(2);
    expect(page.events[0]).toMatchObject({
      id: "44",
      case_id: caseId,
      actor_name: null,
      actor_role: null,
      event_type: "handoff_viewed",
      metadata: { link_id: expect.any(String) },
      created_at: createdAt.toISOString(),
    });
    expect(page.events[1]).toMatchObject({
      id: "43",
      actor_name: "Dr. Ada Okafor",
      actor_role: "junior_doctor",
      event_type: "case_signed_off",
    });
    expect(page.next_before).toBe("43");
  });

  it("returns no cursor on the last page and defaults metadata to an object", async () => {
    const caseId = randomUUID();
    queryMock.mockResolvedValue({
      rows: [
        {
          id: "9",
          case_id: caseId,
          actor_id: DOCTOR.id,
          actor_name: "Dr. Ada Okafor",
          actor_role: "junior_doctor",
          event_type: "case_created",
          metadata: null,
          created_at: new Date("2027-01-02T09:00:00.000Z"),
        },
      ],
      rowCount: 1,
    });

    const page = await listCaseAuditEvents(caseId, {});
    expect(page.events).toHaveLength(1);
    expect(page.events[0].metadata).toEqual({});
    expect(page.next_before).toBeNull();
  });
});
