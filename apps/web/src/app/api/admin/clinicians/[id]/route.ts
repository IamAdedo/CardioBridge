import { getSessionUser } from "@/lib/auth";
import { applyClinicianAdminAction, ClinicianAdminError } from "@/lib/clinicians";
import { jsonError, jsonOk, readJsonBody } from "@/lib/http";

interface AdminActionBody {
  action?: unknown;
  password?: unknown;
}

function handleError(error: unknown) {
  if (error instanceof ClinicianAdminError) {
    return jsonError(error.status, error.code, error.message);
  }
  console.error("clinician admin action failed", error instanceof Error ? error.message : error);
  return jsonError(500, "server_error", "Unable to update the clinician account right now.");
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthenticated", "Sign in to continue.");
  if (user.role !== "admin") return jsonError(403, "forbidden", "Administrator access is required.");

  const body = await readJsonBody<AdminActionBody>(request);
  if (!body) return jsonError(400, "invalid_request", "A JSON request body is required.");
  const { id } = await context.params;

  try {
    const result = await applyClinicianAdminAction(user, id, body);
    return jsonOk(result);
  } catch (error) {
    return handleError(error);
  }
}
