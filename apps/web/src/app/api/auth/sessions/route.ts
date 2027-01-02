import { getCurrentSessionTokenHash, getSessionUser } from "@/lib/auth";
import { jsonError, jsonOk } from "@/lib/http";
import { listUserSessions } from "@/lib/sessions";

export async function GET() {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthenticated", "Sign in to continue.");
  const currentTokenHash = await getCurrentSessionTokenHash();
  if (!currentTokenHash) {
    return jsonError(401, "unauthenticated", "Sign in to continue.");
  }
  try {
    const sessions = await listUserSessions(user.id, currentTokenHash);
    return jsonOk({ sessions });
  } catch (error) {
    console.error("list sessions failed", error instanceof Error ? error.message : error);
    return jsonError(500, "server_error", "Unable to load active sessions right now.");
  }
}
