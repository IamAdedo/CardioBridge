import type { PoolClient } from "pg";
import { query } from "./db";
import type { CaseRow, SessionUser } from "./types";

export interface CaseSummary {
  id: string;
  facility_code: string;
  quality_status: "pass" | "warn" | "fail";
  triage_tier: CaseRow["triage_tier"];
  verified_tier: CaseRow["triage_tier"] | null;
  status: "awaiting_review" | "signed_off";
  created_at: string;
  signed_off_at: string | null;
  clinician_name: string | null;
  effective_tier: CaseRow["triage_tier"];
}

interface CaseQueryRow extends CaseRow {
  clinician_name?: string | null;
  signed_off_by_name?: string | null;
}

function mapCaseRow(row: CaseQueryRow): CaseQueryRow {
  return {
    ...row,
    created_at: new Date(row.created_at).toISOString(),
    expires_at: new Date(row.expires_at).toISOString(),
    signed_off_at: row.signed_off_at ? new Date(row.signed_off_at).toISOString() : null,
    purged_at: row.purged_at ? new Date(row.purged_at).toISOString() : null,
  };
}

export async function getCaseForUser(caseId: string, user: SessionUser): Promise<CaseQueryRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(caseId)) return null;
  const result = await query<CaseQueryRow>(
    `select c.*,
            cu.full_name as clinician_name,
            su.full_name as signed_off_by_name
       from cases c
       left join users cu on cu.id = c.clinician_id
       left join users su on su.id = c.signed_off_by
      where c.id = $1 and c.facility_code = $2 and c.purged_at is null`,
    [caseId, user.facility_code],
  );
  if (result.rows.length === 0) return null;
  return mapCaseRow(result.rows[0]);
}

export async function listCasesForUser(user: SessionUser, limit = 50): Promise<CaseSummary[]> {
  const result = await query<{
    id: string;
    facility_code: string;
    quality_status: CaseSummary["quality_status"];
    triage_tier: CaseSummary["triage_tier"];
    verified_tier: CaseSummary["triage_tier"] | null;
    status: CaseSummary["status"];
    created_at: Date;
    signed_off_at: Date | null;
    clinician_name: string | null;
  }>(
    `select c.id, c.facility_code, c.quality_status, c.triage_tier,
            (c.verified_intervals_json->'triage_tier'->>'value') as verified_tier,
            c.status, c.created_at, c.signed_off_at, u.full_name as clinician_name
       from cases c
       left join users u on u.id = c.clinician_id
      where c.facility_code = $1 and c.purged_at is null
      order by c.created_at desc
      limit $2`,
    [user.facility_code, Math.min(Math.max(limit, 1), 200)],
  );
  return result.rows.map((row) => {
    const effective = row.verified_tier ?? row.triage_tier;
    return {
      ...row,
      created_at: new Date(row.created_at).toISOString(),
      signed_off_at: row.signed_off_at ? new Date(row.signed_off_at).toISOString() : null,
      effective_tier: effective,
    };
  });
}

export async function writeAudit(
  client: PoolClient | null,
  actorId: string | null,
  caseId: string | null,
  eventType: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  const sql = `insert into audit_logs (case_id, actor_id, event_type, metadata) values ($1, $2, $3, $4::jsonb)`;
  const params = [caseId, actorId, eventType, JSON.stringify(metadata)];
  if (client) {
    await client.query(sql, params);
  } else {
    await query(sql, params);
  }
}
