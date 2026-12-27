import { writeAudit } from "./cases";
import { query } from "./db";
import type { HandoffRecord } from "./handoff";

interface HandoffLookupRow {
  link_id: string;
  case_id: string;
  expires_at: Date;
  revoked_at: Date | null;
  case_status: string;
  image_path: string | null;
  image_mime_type: string | null;
}

export async function findHandoffRecord(tokenHash: string): Promise<HandoffRecord | null> {
  const result = await query<HandoffLookupRow>(
    `select h.id as link_id,
            h.case_id,
            h.expires_at,
            h.revoked_at,
            c.status as case_status,
            c.redacted_image_path as image_path,
            c.image_mime_type
       from handoff_links h
       join cases c on c.id = h.case_id
      where h.token_hash = $1
        and c.purged_at is null`,
    [tokenHash],
  );
  if (result.rows.length === 0) return null;
  const row = result.rows[0];
  return {
    id: row.link_id,
    caseId: row.case_id,
    expiresAt: new Date(row.expires_at),
    revokedAt: row.revoked_at ? new Date(row.revoked_at) : null,
    caseStatus: row.case_status,
    imagePath: row.image_path ?? undefined,
    imageMimeType: row.image_mime_type ?? undefined,
  };
}

export class HandoffRaceDeniedError extends Error {}

/**
 * Atomically records access only if the link is still active at write time.
 * This closes the race where a link is revoked/expires between guard and storage read.
 */
export async function touchHandoffAccess(record: HandoffRecord, eventType: string): Promise<void> {
  const result = await query<{ id: string }>(
    `update handoff_links
        set last_accessed_at = now(), access_count = access_count + 1
      where id = $1
        and revoked_at is null
        and expires_at > now()
      returning id`,
    [record.id],
  );
  if (result.rowCount === 0) {
    throw new HandoffRaceDeniedError("Handoff link is no longer active.");
  }
  // Audit trail is de-identified: link id + case id only, never the raw token.
  await writeAudit(null, null, record.caseId, eventType, { link_id: record.id }).catch(() => undefined);
}
