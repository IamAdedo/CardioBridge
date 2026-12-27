import { query } from "@/lib/db";
import { resolveHandoffAccess, type HandoffRecord } from "@/lib/handoff";
import { renderDenialHtml, renderHandoffHtml, type PublicHandoffCase } from "@/lib/handoff-page";
import { findHandoffRecord, HandoffRaceDeniedError, touchHandoffAccess } from "@/lib/handoff-server";
import { hashToken } from "@/lib/privacy-server";
import type { CaseRow } from "@/lib/types";

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,200}$/;

function denialResponse(status: 404 | 410): Response {
  return new Response(renderDenialHtml(status), {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store, private",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function GET(_request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  if (!TOKEN_PATTERN.test(token)) return denialResponse(404);

  try {
    const resolution = await resolveHandoffAccess<{ caseRow: PublicHandoffCase; linkExpiresAt: Date }>(hashToken(token), {
      findByTokenHash: findHandoffRecord,
      now: new Date(),
      onActive: async (record: HandoffRecord) => {
        // Guard (not found / expired / revoked) has already passed before this runs.
        await touchHandoffAccess(record, "handoff_viewed");
        const result = await query<CaseRow & { signed_off_by_name: string | null }>(
          `select c.*, su.full_name as signed_off_by_name
             from cases c
             left join users su on su.id = c.signed_off_by
            where c.id = $1 and c.status = 'signed_off' and c.purged_at is null`,
          [record.caseId],
        );
        if (result.rows.length === 0) throw new HandoffRaceDeniedError();
        const row = result.rows[0];
        const caseRow: PublicHandoffCase = {
          ...row,
          created_at: new Date(row.created_at).toISOString(),
          expires_at: new Date(row.expires_at).toISOString(),
          signed_off_at: row.signed_off_at ? new Date(row.signed_off_at).toISOString() : null,
          purged_at: row.purged_at ? new Date(row.purged_at).toISOString() : null,
        };
        return { caseRow, linkExpiresAt: new Date(record.expiresAt) };
      },
    });

    if (resolution.status !== 200) return denialResponse(resolution.status);
    const html = renderHandoffHtml(resolution.data.caseRow, token, resolution.data.linkExpiresAt);
    return new Response(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store, private",
        "Referrer-Policy": "no-referrer",
        "X-Robots-Tag": "noindex, nofollow",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy":
          "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      },
    });
  } catch (error) {
    if (error instanceof HandoffRaceDeniedError) return denialResponse(410);
    console.error("handoff page failed", error instanceof Error ? error.message : error);
    return denialResponse(404);
  }
}
