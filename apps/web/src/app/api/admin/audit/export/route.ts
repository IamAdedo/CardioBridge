import { getSessionUser } from "@/lib/auth";
import {
  AuditError,
  auditEventsToCsv,
  exportFacilityAuditEvents,
} from "@/lib/audit";
import { writeAudit } from "@/lib/cases";
import { jsonError } from "@/lib/http";

function handleError(error: unknown) {
  if (error instanceof AuditError) {
    return jsonError(error.status, error.code, error.message);
  }
  console.error("audit export failed", error instanceof Error ? error.message : error);
  return jsonError(500, "server_error", "Unable to export the audit trail right now.");
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthenticated", "Sign in to continue.");
  if (user.role !== "admin") return jsonError(403, "forbidden", "Administrator access is required.");

  const params = new URL(request.url).searchParams;
  const eventTypeInput = params.get("event_type") ?? undefined;

  try {
    const result = await exportFacilityAuditEvents(user, { event_type: eventTypeInput });
    const csv = auditEventsToCsv(result.events);

    await writeAudit(null, user.id, null, "audit_exported", {
      event_type: params.get("event_type")?.trim() || null,
      row_count: result.events.length,
      truncated: result.truncated,
    });

    const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
    const facility = user.facility_code.replace(/[^A-Za-z0-9_-]/g, "_");
    const filename = `cardiobridge-audit-${facility}-${stamp}.csv`;

    return new Response(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store, max-age=0",
        "X-Content-Type-Options": "nosniff",
        "X-Audit-Export-Truncated": result.truncated ? "true" : "false",
      },
    });
  } catch (error) {
    return handleError(error);
  }
}
