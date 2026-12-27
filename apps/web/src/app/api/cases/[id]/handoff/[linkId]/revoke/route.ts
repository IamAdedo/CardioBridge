import { getSessionUser } from "@/lib/auth";
import { getCaseForUser, writeAudit } from "@/lib/cases";
import { query } from "@/lib/db";
import { jsonError, jsonOk } from "@/lib/http";

export async function POST(_request: Request, context: { params: Promise<{ id: string; linkId: string }> }) {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthenticated", "Sign in to continue.");
  const { id, linkId } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(linkId)) return jsonError(404, "not_found", "Handoff link not found.");

  try {
    const found = await getCaseForUser(id, user);
    if (!found) return jsonError(404, "not_found", "Case not found.");

    const existing = await query<{ id: string; revoked_at: Date | null; expires_at: Date }>(
      `select id, revoked_at, expires_at from handoff_links where id = $1 and case_id = $2`,
      [linkId, id],
    );
    if (existing.rows.length === 0) return jsonError(404, "not_found", "Handoff link not found.");

    if (!existing.rows[0].revoked_at) {
      await query(`update handoff_links set revoked_at = now() where id = $1 and revoked_at is null`, [linkId]);
      await writeAudit(null, user.id, id, "handoff_revoked", { link_id: linkId });
    }

    const updated = await query<{
      id: string;
      expires_at: Date;
      revoked_at: Date | null;
      created_at: Date;
      last_accessed_at: Date | null;
      access_count: number;
    }>(
      `select id, expires_at, revoked_at, created_at, last_accessed_at, access_count
         from handoff_links where id = $1`,
      [linkId],
    );
    const row = updated.rows[0];
    const expired = new Date(row.expires_at).getTime() <= Date.now();
    return jsonOk({
      link: {
        id: row.id,
        expires_at: new Date(row.expires_at).toISOString(),
        revoked_at: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
        created_at: new Date(row.created_at).toISOString(),
        last_accessed_at: row.last_accessed_at ? new Date(row.last_accessed_at).toISOString() : null,
        access_count: row.access_count,
        status: row.revoked_at ? "revoked" : expired ? "expired" : "active",
      },
    });
  } catch (error) {
    console.error("revoke handoff failed", error instanceof Error ? error.message : error);
    return jsonError(500, "server_error", "Unable to revoke the link right now.");
  }
}
