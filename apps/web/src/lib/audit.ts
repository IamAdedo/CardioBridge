import { query } from "./db";
import type { Role, SessionUser } from "./types";

export interface AuditEventView {
  id: string;
  case_id: string | null;
  actor_id: string | null;
  actor_name: string | null;
  actor_role: Role | null;
  event_type: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface AuditEventPage {
  events: AuditEventView[];
  next_before: string | null;
}

export interface AuditExportResult {
  events: AuditEventView[];
  truncated: boolean;
}

export const AUDIT_EXPORT_MAX_ROWS = 5000;

export interface AuditQuery {
  eventType: string | null;
  before: string | null;
  limit: number;
}

export class AuditError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "AuditError";
    this.status = status;
    this.code = code;
  }
}

export type AuditQueryValidation =
  | { ok: true; value: AuditQuery }
  | { ok: false; message: string };

const EVENT_TYPE_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
const CASE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BIGINT_MAX = 9223372036854775807n;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

export function validateAuditQuery(input: {
  event_type?: unknown;
  before?: unknown;
  limit?: unknown;
}): AuditQueryValidation {
  let eventType: string | null = null;
  if (input.event_type !== undefined && input.event_type !== null && input.event_type !== "") {
    if (typeof input.event_type !== "string") {
      return { ok: false, message: "Invalid event type filter." };
    }
    const trimmed = input.event_type.trim();
    if (trimmed !== "" && !EVENT_TYPE_PATTERN.test(trimmed)) {
      return { ok: false, message: "Invalid event type filter." };
    }
    eventType = trimmed === "" ? null : trimmed;
  }

  let before: string | null = null;
  if (input.before !== undefined && input.before !== null && input.before !== "") {
    if (typeof input.before !== "string" || !/^[1-9][0-9]{0,18}$/.test(input.before.trim())) {
      return { ok: false, message: "Invalid pagination cursor." };
    }
    const trimmed = input.before.trim();
    if (BigInt(trimmed) > BIGINT_MAX) {
      return { ok: false, message: "Invalid pagination cursor." };
    }
    before = trimmed;
  }

  let limit = DEFAULT_LIMIT;
  if (input.limit !== undefined && input.limit !== null && input.limit !== "") {
    if (typeof input.limit !== "string" && typeof input.limit !== "number") {
      return { ok: false, message: "Invalid page size." };
    }
    const parsed = typeof input.limit === "number" ? input.limit : Number(input.limit);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_LIMIT) {
      return { ok: false, message: `Limit must be an integer between 1 and ${MAX_LIMIT}.` };
    }
    limit = parsed;
  }

  return { ok: true, value: { eventType, before, limit } };
}

function assertAdmin(actor: SessionUser): void {
  if (actor.role !== "admin") {
    throw new AuditError(403, "forbidden", "Administrator access is required.");
  }
}

interface AuditRow {
  id: string;
  case_id: string | null;
  actor_id: string | null;
  actor_name: string | null;
  actor_role: Role | null;
  event_type: string;
  metadata: Record<string, unknown> | null;
  created_at: Date;
}

function mapAuditRow(row: AuditRow): AuditEventView {
  return {
    id: row.id,
    case_id: row.case_id,
    actor_id: row.actor_id,
    actor_name: row.actor_name,
    actor_role: row.actor_role,
    event_type: row.event_type,
    metadata: row.metadata ?? {},
    created_at: new Date(row.created_at).toISOString(),
  };
}

/**
 * Facility-scoped audit trail for administrators. Events are attributed to a facility
 * through their case or actor; unauthenticated global events with neither are not exposed.
 */
export async function listFacilityAuditEvents(
  actor: SessionUser,
  input: { event_type?: unknown; before?: unknown; limit?: unknown },
): Promise<AuditEventPage> {
  assertAdmin(actor);
  const validation = validateAuditQuery(input);
  if (!validation.ok) {
    throw new AuditError(400, "invalid_request", validation.message);
  }
  const { eventType, before, limit } = validation.value;

  const result = await query<AuditRow>(
    `select a.id::text as id,
            a.case_id,
            a.actor_id,
            a.event_type,
            a.metadata,
            a.created_at,
            u.full_name as actor_name,
            u.role as actor_role
       from audit_logs a
       left join cases c on c.id = a.case_id
       left join users u on u.id = a.actor_id
      where coalesce(c.facility_code, u.facility_code, a.metadata->>'facility_code') = $1
        and ($2::text is null or a.event_type = $2)
        and ($3::bigint is null or a.id < $3)
      order by a.id desc
      limit $4`,
    [actor.facility_code, eventType, before, limit + 1],
  );

  const hasMore = result.rows.length > limit;
  const pageRows = hasMore ? result.rows.slice(0, limit) : result.rows;
  const events = pageRows.map(mapAuditRow);

  return {
    events,
    next_before: hasMore && events.length > 0 ? events[events.length - 1].id : null,
  };
}

/**
 * Facility-scoped audit events for CSV export, ordered newest first and capped at
 * AUDIT_EXPORT_MAX_ROWS. `truncated` is true when more matching events exist.
 */
export async function exportFacilityAuditEvents(
  actor: SessionUser,
  input: { event_type?: unknown },
): Promise<AuditExportResult> {
  assertAdmin(actor);
  const validation = validateAuditQuery({ event_type: input.event_type });
  if (!validation.ok) {
    throw new AuditError(400, "invalid_request", validation.message);
  }
  const eventType = validation.value.eventType;

  const result = await query<AuditRow>(
    `select a.id::text as id,
            a.case_id,
            a.actor_id,
            a.event_type,
            a.metadata,
            a.created_at,
            u.full_name as actor_name,
            u.role as actor_role
       from audit_logs a
       left join cases c on c.id = a.case_id
       left join users u on u.id = a.actor_id
      where coalesce(c.facility_code, u.facility_code, a.metadata->>'facility_code') = $1
        and ($2::text is null or a.event_type = $2)
      order by a.id desc
      limit $3`,
    [actor.facility_code, eventType, AUDIT_EXPORT_MAX_ROWS + 1],
  );

  const truncated = result.rows.length > AUDIT_EXPORT_MAX_ROWS;
  const rows = truncated ? result.rows.slice(0, AUDIT_EXPORT_MAX_ROWS) : result.rows;
  return { events: rows.map(mapAuditRow), truncated };
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  // Prefix spreadsheet formula triggers so exported cells are treated as text.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

/** Serialize audit events to RFC 4180 CSV with formula-injection protection. */
export function auditEventsToCsv(events: AuditEventView[]): string {
  const header = [
    "id",
    "created_at",
    "event_type",
    "case_id",
    "actor_id",
    "actor_name",
    "actor_role",
    "metadata",
  ];
  const lines = [header.map(csvCell).join(",")];
  for (const event of events) {
    lines.push(
      [
        event.id,
        event.created_at,
        event.event_type,
        event.case_id ?? "",
        event.actor_id ?? "",
        event.actor_name ?? "",
        event.actor_role ?? "",
        JSON.stringify(event.metadata ?? {}),
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}

/**
 * Immutable activity trail for a single case. Callers must already have verified
 * that the authenticated user's facility owns the case (for example via getCaseForUser).
 */
export async function listCaseAuditEvents(
  caseId: string,
  input: { event_type?: unknown; before?: unknown; limit?: unknown },
): Promise<AuditEventPage> {
  if (!CASE_ID_PATTERN.test(caseId)) {
    throw new AuditError(404, "not_found", "Case not found.");
  }
  const validation = validateAuditQuery(input);
  if (!validation.ok) {
    throw new AuditError(400, "invalid_request", validation.message);
  }
  const { eventType, before, limit } = validation.value;

  const result = await query<AuditRow>(
    `select a.id::text as id,
            a.case_id,
            a.actor_id,
            a.event_type,
            a.metadata,
            a.created_at,
            u.full_name as actor_name,
            u.role as actor_role
       from audit_logs a
       left join users u on u.id = a.actor_id
      where a.case_id = $1
        and ($2::text is null or a.event_type = $2)
        and ($3::bigint is null or a.id < $3)
      order by a.id desc
      limit $4`,
    [caseId, eventType, before, limit + 1],
  );

  const hasMore = result.rows.length > limit;
  const pageRows = hasMore ? result.rows.slice(0, limit) : result.rows;
  const events = pageRows.map(mapAuditRow);

  return {
    events,
    next_before: hasMore && events.length > 0 ? events[events.length - 1].id : null,
  };
}
