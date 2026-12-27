import { getSessionUser } from "@/lib/auth";
import { getCaseForUser } from "@/lib/cases";
import { jsonError, jsonOk } from "@/lib/http";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthenticated", "Sign in to continue.");
  const { id } = await context.params;
  try {
    const found = await getCaseForUser(id, user);
    if (!found) return jsonError(404, "not_found", "Case not found.");
    return jsonOk({ case: found });
  } catch (error) {
    console.error("get case failed", error instanceof Error ? error.message : error);
    return jsonError(500, "server_error", "Unable to load the case right now.");
  }
}
