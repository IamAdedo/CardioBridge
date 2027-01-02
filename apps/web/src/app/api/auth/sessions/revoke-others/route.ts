import { getCurrentSessionTokenHash, getSessionUser } from "@/lib/auth";
import { jsonError, jsonOk } from "@/lib/http";
import { revokeOtherUserSessions } from "@/lib/sessions";

export async function POST() {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthenticated", "Sign in to continue.");
  const currentTokenHash = await getCurrentSessionTokenHash();
  if (!currentTokenHash) {
    return jsonError(401, "unauthenticated", "Sign in to continue.");
  }
  try {
    const revoked = await revokeOtherUserSessions(user.id, currentTokenHash);
    return jsonOk({ revoked });
  } catch (error) {
    console.error("revoke other sessions failed", error instanceof Error ? error.message : error);
    return jsonError(500, "server_error", "Unable to sign out other sessions right now.");
  }
}
