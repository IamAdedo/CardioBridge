import { getSessionUser } from "@/lib/auth";
import { getCaseForUser } from "@/lib/cases";
import { jsonError } from "@/lib/http";
import { readEncryptedImage } from "@/lib/storage";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthenticated", "Sign in to continue.");
  const { id } = await context.params;
  try {
    const found = await getCaseForUser(id, user);
    if (!found) return jsonError(404, "not_found", "Case not found.");
    const bytes = await readEncryptedImage(found.redacted_image_path);
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "Content-Type": found.image_mime_type,
        "Content-Length": String(bytes.length),
        "Cache-Control": "no-store, private",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "inline",
      },
    });
  } catch (error) {
    console.error("case image read failed", error instanceof Error ? error.message : error);
    return jsonError(404, "image_unavailable", "Image is unavailable.");
  }
}
