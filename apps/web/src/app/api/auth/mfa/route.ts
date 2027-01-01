import { getSessionUser } from "@/lib/auth";
import { jsonError, jsonOk } from "@/lib/http";
import { getMfaStatus } from "@/lib/mfa-server";

export async function GET() {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthenticated", "Sign in to continue.");
  try {
    const status = await getMfaStatus(user.id);
    return jsonOk(status);
  } catch (error) {
    console.error("mfa status failed", error instanceof Error ? error.message : error);
    return jsonError(500, "server_error", "Unable to load security settings right now.");
  }
}
