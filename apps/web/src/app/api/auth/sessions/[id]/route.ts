import { getCurrentSessionTokenHash, getSessionUser } from "@/lib/auth";
import { jsonError, jsonOk } from "@/lib/http";
import { revokeUserSession } from "@/lib/sessions";

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthenticated", "Sign in to continue.");
  const currentTokenHash = await getCurrentSessionTokenHash();
  if (!currentTokenHash) {
    return jsonError(401, "unauthenticated", "Sign in to continue.");
  }
  try {
    const { id } = await context.params;
    const result = await revokeUserSession(user.id, id, currentTokenHash);
    if (result === "current") {
      return jsonError(
        400,
        "current_session",
        "Use Sign out to end your current session instead.",
      );
    }
    if (result === "not_found") {
      return jsonError(404, "not_found", "Session not found or already signed out.");
    }
    return jsonOk({ revoked: true });
  } catch (error) {
    console.error("revoke session failed", error instanceof Error ? error.message : error);
    return jsonError(500, "server_error", "Unable to sign out that session right now.");
  }
}
