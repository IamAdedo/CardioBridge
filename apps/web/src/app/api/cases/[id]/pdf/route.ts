import { getSessionUser } from "@/lib/auth";
import { getCaseForUser, writeAudit } from "@/lib/cases";
import { jsonError } from "@/lib/http";
import { generateCasePdf } from "@/lib/pdf";
import { shortCaseId } from "@/lib/clinical";
import { readEncryptedImage } from "@/lib/storage";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthenticated", "Sign in to continue.");
  const { id } = await context.params;
  try {
    const found = await getCaseForUser(id, user);
    if (!found) return jsonError(404, "not_found", "Case not found.");
    if (found.status !== "signed_off") {
      return jsonError(409, "not_signed_off", "Sign off the case before exporting a consult PDF.");
    }
    const imageBytes = await readEncryptedImage(found.redacted_image_path);
    const pdf = await generateCasePdf(found, imageBytes);
    await writeAudit(null, user.id, id, "pdf_exported", { bytes: pdf.length });
    return new Response(new Uint8Array(pdf), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Length": String(pdf.length),
        "Content-Disposition": `attachment; filename="CardioBridge-${shortCaseId(found.id)}.pdf"`,
        "Cache-Control": "no-store, private",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error("pdf export failed", error instanceof Error ? error.message : error);
    return jsonError(500, "server_error", "Unable to generate the PDF right now.");
  }
}
