import { getSessionUser } from "@/lib/auth";
import { AuditError, listFacilityAuditEvents } from "@/lib/audit";
import { jsonError, jsonOk } from "@/lib/http";

function handleError(error: unknown) {
  if (error instanceof AuditError) {
    return jsonError(error.status, error.code, error.message);
  }
  console.error("audit log query failed", error instanceof Error ? error.message : error);
  return jsonError(500, "server_error", "Unable to load the audit trail right now.");
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthenticated", "Sign in to continue.");
  if (user.role !== "admin") return jsonError(403, "forbidden", "Administrator access is required.");

  const params = new URL(request.url).searchParams;
  try {
    const page = await listFacilityAuditEvents(user, {
      event_type: params.get("event_type") ?? undefined,
      before: params.get("before") ?? undefined,
      limit: params.get("limit") ?? undefined,
    });
    return jsonOk({ facility_code: user.facility_code, ...page });
  } catch (error) {
    return handleError(error);
  }
}
