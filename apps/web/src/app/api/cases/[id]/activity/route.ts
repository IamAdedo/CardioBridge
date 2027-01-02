import { getSessionUser } from "@/lib/auth";
import { AuditError, listCaseAuditEvents } from "@/lib/audit";
import { getCaseForUser } from "@/lib/cases";
import { jsonError, jsonOk } from "@/lib/http";

function handleError(error: unknown) {
  if (error instanceof AuditError) {
    return jsonError(error.status, error.code, error.message);
  }
  console.error("case activity query failed", error instanceof Error ? error.message : error);
  return jsonError(500, "server_error", "Unable to load case activity right now.");
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthenticated", "Sign in to continue.");

  const { id } = await context.params;
  try {
    const found = await getCaseForUser(id, user);
    if (!found) return jsonError(404, "not_found", "Case not found.");

    const params = new URL(request.url).searchParams;
    const page = await listCaseAuditEvents(id, {
      event_type: params.get("event_type") ?? undefined,
      before: params.get("before") ?? undefined,
      limit: params.get("limit") ?? undefined,
    });
    return jsonOk({ case_id: id, ...page });
  } catch (error) {
    return handleError(error);
  }
}
