import { computeRedactionProof, getInferenceSecret } from "./privacy-server";
import type { InferenceResult } from "./types";

export class InferenceError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "InferenceError";
    this.status = status;
    this.code = code;
  }
}

export interface CallInferenceParams {
  image: Buffer;
  mimeType: string;
  confirmedAt: string;
}

function inferenceBaseUrl(): string {
  return (process.env.INFERENCE_URL ?? "http://localhost:8000").replace(/\/+$/, "");
}

export async function callInference(params: CallInferenceParams): Promise<InferenceResult> {
  const secret = getInferenceSecret();
  const proof = computeRedactionProof(params.image, params.confirmedAt, secret);
  const timeoutMs = Math.max(1000, Number(process.env.INFERENCE_TIMEOUT_MS ?? 12000));

  const form = new FormData();
  const bytes = new Uint8Array(params.image);
  const filename = params.mimeType === "image/webp" ? "redacted-ecg.webp" : "redacted-ecg.png";
  form.append("image", new Blob([bytes], { type: params.mimeType }), filename);
  form.append("redaction_attestation", "true");
  form.append("redaction_confirmed_at", params.confirmedAt);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  try {
    response = await fetch(`${inferenceBaseUrl()}/v1/triage`, {
      method: "POST",
      body: form,
      headers: { "X-Redaction-Proof": proof },
      signal: controller.signal,
      cache: "no-store",
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new InferenceError(504, "inference_timeout", "Inference worker timed out. Please retry.");
    }
    throw new InferenceError(
      502,
      "inference_unreachable",
      "Inference worker is unavailable. Please retry in a moment.",
    );
  } finally {
    clearTimeout(timer);
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const detail =
      payload && typeof payload === "object" && "detail" in payload
        ? (payload as { detail?: unknown }).detail
        : undefined;
    if (detail && typeof detail === "object") {
      const d = detail as { code?: string; message?: string };
      throw new InferenceError(
        response.status,
        d.code ?? "inference_error",
        d.message ?? "Inference worker rejected the upload.",
      );
    }
    throw new InferenceError(response.status, "inference_error", "Inference worker rejected the upload.");
  }

  return payload as InferenceResult;
}
