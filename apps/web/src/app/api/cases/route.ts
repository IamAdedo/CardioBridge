import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { getSessionUser } from "@/lib/auth";
import { getCaseForUser, listCasesForUser, writeAudit } from "@/lib/cases";
import { withTransaction } from "@/lib/db";
import { jsonError, jsonOk } from "@/lib/http";
import { callInference, InferenceError } from "@/lib/inference-client";
import { MAX_UPLOAD_BYTES, sha256Hex } from "@/lib/privacy-server";
import { deleteEncryptedImage, storeEncryptedImage } from "@/lib/storage";

const ALLOWED_MIME = new Set(["image/png", "image/webp"]);
const MAX_ATTESTATION_AGE_MS = 3600 * 1000;
const MAX_FUTURE_SKEW_MS = 300 * 1000;

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthenticated", "Sign in to continue.");
  try {
    const url = new URL(request.url);
    const limit = Number(url.searchParams.get("limit") ?? 50);
    const cases = await listCasesForUser(user, Number.isFinite(limit) ? limit : 50);
    return jsonOk({ cases });
  } catch (error) {
    console.error("list cases failed", error instanceof Error ? error.message : error);
    return jsonError(500, "server_error", "Unable to load cases right now.");
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthenticated", "Sign in to continue.");

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return jsonError(400, "invalid_request", "Expected a multipart form upload.");
  }

  const image = form.get("image");
  const attestation = form.get("redaction_attestation");
  const confirmedAtRaw = form.get("redaction_confirmed_at");
  const clientProcessingMsRaw = form.get("client_processing_ms");

  // Gateway-side defense-in-depth: reject before any inference call if the
  // client redaction attestation is missing or stale. The inference API enforces
  // the same contract independently (Invariant 1).
  if (attestation !== "true") {
    await writeAudit(null, user.id, null, "capture_rejected", { code: "attestation_missing" }).catch(() => undefined);
    return jsonError(403, "attestation_missing", "Redaction attestation is required before upload.");
  }
  if (typeof confirmedAtRaw !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(confirmedAtRaw)) {
    return jsonError(400, "attestation_invalid", "Redaction confirmation timestamp is missing or malformed.");
  }
  const confirmedAtMs = Date.parse(confirmedAtRaw);
  const now = Date.now();
  if (!Number.isFinite(confirmedAtMs)) {
    return jsonError(400, "attestation_invalid", "Redaction confirmation timestamp is invalid.");
  }
  if (now - confirmedAtMs > MAX_ATTESTATION_AGE_MS) {
    return jsonError(403, "attestation_expired", "Redaction confirmation is stale. Re-confirm redaction and retry.");
  }
  if (confirmedAtMs - now > MAX_FUTURE_SKEW_MS) {
    return jsonError(400, "attestation_invalid", "Redaction confirmation timestamp is in the future.");
  }

  if (!(image instanceof Blob)) {
    return jsonError(400, "image_missing", "A redacted ECG image is required.");
  }
  if (image.size <= 0) {
    return jsonError(400, "image_empty", "The uploaded image is empty.");
  }
  if (image.size > MAX_UPLOAD_BYTES) {
    return jsonError(413, "payload_too_large", "Redacted image must be 1.2 MB or smaller. Reduce quality and retry.");
  }
  if (!ALLOWED_MIME.has(image.type)) {
    return jsonError(415, "unsupported_media_type", "Only freshly re-encoded PNG or WebP images are accepted.");
  }

  const bytes = Buffer.from(await image.arrayBuffer());
  if (bytes.length !== image.size) {
    return jsonError(400, "image_invalid", "Uploaded image could not be read completely.");
  }

  let inferenceResult;
  const startedAt = Date.now();
  try {
    inferenceResult = await callInference({
      image: bytes,
      mimeType: image.type,
      confirmedAt: confirmedAtRaw,
    });
  } catch (error) {
    if (error instanceof InferenceError) {
      await writeAudit(null, user.id, null, "capture_rejected", {
        code: error.code,
        status: error.status,
      }).catch(() => undefined);
      const status = error.status >= 400 && error.status < 600 ? error.status : 502;
      return jsonError(status, error.code, error.message);
    }
    console.error("inference call failed", error instanceof Error ? error.message : error);
    return jsonError(502, "inference_unreachable", "Inference worker is unavailable. Please retry in a moment.");
  }
  const serverLatencyMs = Date.now() - startedAt;

  const inputSummary = inferenceResult.input_summary;
  let width = inputSummary?.width ?? 0;
  let height = inputSummary?.height ?? 0;
  if (!width || !height) {
    try {
      const meta = await sharp(bytes).metadata();
      width = meta.width ?? 0;
      height = meta.height ?? 0;
    } catch {
      return jsonError(400, "image_invalid", "Unable to read image dimensions.");
    }
  }
  if (!width || !height) {
    return jsonError(400, "image_invalid", "Unable to read image dimensions.");
  }

  const caseId = randomUUID();
  let storedPath: string | null = null;
  try {
    storedPath = await storeEncryptedImage(caseId, bytes);
    const imageSha = sha256Hex(bytes);
    const intervals = inferenceResult.measurements?.intervals ?? null;
    const clientProcessingMs = Number(clientProcessingMsRaw);

    await withTransaction(async (client) => {
      await client.query(
        `insert into cases (
           id, clinician_id, facility_code, redacted_image_path, image_mime_type,
           image_sha256, image_bytes, image_width, image_height, quality_status,
           quality_report_json, triage_tier, ai_intervals_json, ai_result_json
         ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13::jsonb,$14::jsonb)`,
        [
          caseId,
          user.id,
          user.facility_code,
          storedPath,
          image.type,
          imageSha,
          bytes.length,
          width,
          height,
          inferenceResult.quality.status,
          JSON.stringify(inferenceResult.quality),
          inferenceResult.triage.tier,
          intervals ? JSON.stringify(intervals) : null,
          JSON.stringify(inferenceResult),
        ],
      );
      await writeAudit(client, user.id, caseId, "case_created", {
        quality_status: inferenceResult.quality.status,
        triage_tier: inferenceResult.triage.tier,
        image_bytes: bytes.length,
        image_mime_type: image.type,
        image_sha256: imageSha,
        redaction_attestation: true,
        redaction_confirmed_at: confirmedAtRaw,
        inference_ms: serverLatencyMs,
        client_processing_ms: Number.isFinite(clientProcessingMs) ? Math.round(clientProcessingMs) : null,
      });
    });
  } catch (error) {
    if (storedPath) {
      await deleteEncryptedImage(storedPath).catch(() => undefined);
    }
    console.error("case persistence failed", error instanceof Error ? error.message : error);
    return jsonError(500, "server_error", "Unable to save the case right now. Please retry.");
  }

  const created = await getCaseForUser(caseId, user);
  return jsonOk(
    {
      case: created
        ? {
            id: created.id,
            quality_status: created.quality_status,
            triage_tier: created.triage_tier,
            status: created.status,
            created_at: created.created_at,
          }
        : { id: caseId },
    },
    201,
  );
}
