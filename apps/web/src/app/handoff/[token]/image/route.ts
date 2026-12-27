import { resolveHandoffAccess, type HandoffRecord } from "@/lib/handoff";
import { findHandoffRecord, HandoffRaceDeniedError, touchHandoffAccess } from "@/lib/handoff-server";
import { hashToken } from "@/lib/privacy-server";
import { readEncryptedImage } from "@/lib/storage";

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,200}$/;

function denial(status: 404 | 410, reason: string): Response {
  // Plain-text denial only: no image bytes, no image content type, no storage read.
  return new Response(status === 410 ? "Gone: handoff link expired or revoked." : "Not found.", {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store, private",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow",
      "X-Content-Type-Options": "nosniff",
      "X-Handoff-Denial-Reason": reason,
    },
  });
}

export async function GET(_request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  if (!TOKEN_PATTERN.test(token)) return denial(404, "not_found");

  try {
    const resolution = await resolveHandoffAccess<{ bytes: Buffer; mimeType: string }>(hashToken(token), {
      findByTokenHash: findHandoffRecord,
      now: new Date(),
      onActive: async (record: HandoffRecord) => {
        // Invariant 3: classification above must be active before touching storage.
        await touchHandoffAccess(record, "handoff_image_accessed");
        if (!record.imagePath || !record.imageMimeType) {
          throw new HandoffRaceDeniedError();
        }
        const bytes = await readEncryptedImage(record.imagePath);
        return { bytes, mimeType: record.imageMimeType };
      },
    });

    if (resolution.status !== 200) return denial(resolution.status, resolution.reason);

    const { bytes, mimeType } = resolution.data;
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "Content-Type": mimeType,
        "Content-Length": String(bytes.length),
        "Cache-Control": "no-store, private",
        "Referrer-Policy": "no-referrer",
        "X-Robots-Tag": "noindex, nofollow",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "inline",
      },
    });
  } catch (error) {
    if (error instanceof HandoffRaceDeniedError) return denial(410, "expired_or_revoked");
    console.error("handoff image failed", error instanceof Error ? error.message : error);
    return denial(404, "not_found");
  }
}
