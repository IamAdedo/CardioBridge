"use client";

import {
  clampBox,
  clampCorners,
  computeHomography,
  defaultCorners,
  isConvexQuad,
  mapPoint,
  quadOutputSize,
  rotatedCanvasSize,
  type Point,
  type RedactionBox,
} from "./geometry";

export const MAX_WORKING_DIMENSION = 1800;
export const MAX_UPLOAD_BYTES = 1_200_000;
const PAPER = "#fbf7f4";

function makeCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

function getContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext("2d", { willReadFrequently: false });
  if (!ctx) throw new Error("This browser does not support HTML5 Canvas.");
  return ctx;
}

/** Downscale oversized captures so browser redaction/compression stays fast (<2s target). */
function scaledSize(width: number, height: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= MAX_WORKING_DIMENSION) return { width, height };
  const ratio = MAX_WORKING_DIMENSION / longest;
  return { width: Math.round(width * ratio), height: Math.round(height * ratio) };
}

function drawSourceToCanvas(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
): HTMLCanvasElement {
  const { width, height } = scaledSize(sourceWidth, sourceHeight);
  const canvas = makeCanvas(width, height);
  const ctx = getContext(canvas);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, width, height);
  return canvas;
}

export async function decodeImageBlob(blob: Blob): Promise<HTMLCanvasElement> {
  if (blob.type === "application/pdf" || /\.pdf$/i.test((blob as File).name ?? "")) {
    return decodePdfBlob(blob);
  }
  if (blob.type && !blob.type.startsWith("image/")) {
    throw new Error("Unsupported file type. Use a JPEG, PNG, WebP image or a PDF.");
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
  } catch {
    try {
      bitmap = await createImageBitmap(blob);
    } catch {
      throw new Error("Unable to decode this image. Try a JPEG, PNG, or PDF.");
    }
  }
  try {
    return drawSourceToCanvas(bitmap, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}

async function decodePdfBlob(blob: Blob): Promise<HTMLCanvasElement> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
  const data = new Uint8Array(await blob.arrayBuffer());
  const loadingTask = pdfjs.getDocument({ data });
  let pdf;
  try {
    pdf = await loadingTask.promise;
  } catch {
    await loadingTask.destroy().catch(() => undefined);
    throw new Error("Unable to read this PDF. Make sure it is not password-protected.");
  }
  try {
    const page = await pdf.getPage(1);
    const baseViewport = page.getViewport({ scale: 1 });
    const longest = Math.max(baseViewport.width, baseViewport.height);
    const scale = Math.min(2.5, MAX_WORKING_DIMENSION / longest);
    const viewport = page.getViewport({ scale });
    const canvas = makeCanvas(viewport.width, viewport.height);
    const ctx = getContext(canvas);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas, canvasContext: ctx, viewport }).promise;
    return canvas;
  } finally {
    await loadingTask.destroy();
  }
}

/** Rotate the working canvas about its center into an expanded (unclipped) canvas. */
export function rotateCanvas(source: HTMLCanvasElement, degrees: number): HTMLCanvasElement {
  if (Math.abs(degrees) < 0.05) return cloneCanvas(source);
  const { width, height } = rotatedCanvasSize(source.width, source.height, degrees);
  const canvas = makeCanvas(width, height);
  const ctx = getContext(canvas);
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((degrees * Math.PI) / 180);
  ctx.drawImage(source, -source.width / 2, -source.height / 2);
  return canvas;
}

function cloneCanvas(source: HTMLCanvasElement): HTMLCanvasElement {
  const canvas = makeCanvas(source.width, source.height);
  getContext(canvas).drawImage(source, 0, 0);
  return canvas;
}

export function cornersAreDefault(canvas: HTMLCanvasElement, corners: Point[]): boolean {
  return corners.every((corner, index) => {
    const ref = defaultCorners(canvas.width, canvas.height)[index];
    return Math.hypot(corner.x - ref.x, corner.y - ref.y) < 1.5;
  });
}

/** 4-corner perspective correction: samples source quad into an axis-aligned canvas. */
export function warpPerspective(source: HTMLCanvasElement, corners: Point[]): HTMLCanvasElement {
  if (!isConvexQuad(corners)) {
    throw new Error("Framing corners must form a non-self-intersecting quadrilateral.");
  }
  if (cornersAreDefault(source, corners)) return cloneCanvas(source);

  const requested = quadOutputSize(corners);
  const scaled = scaledSize(requested.width, requested.height);
  const outWidth = scaled.width;
  const outHeight = scaled.height;
  const rect: Point[] = [
    { x: 0, y: 0 },
    { x: outWidth, y: 0 },
    { x: outWidth, y: outHeight },
    { x: 0, y: outHeight },
  ];
  // Destination pixel -> source pixel mapping.
  const h = computeHomography(rect, corners);
  const srcCtx = getContext(source);
  const src = srcCtx.getImageData(0, 0, source.width, source.height);
  const sw = source.width;
  const sh = source.height;
  const output = makeCanvas(outWidth, outHeight);
  const outCtx = getContext(output);
  const outImage = outCtx.createImageData(outWidth, outHeight);
  const sData = src.data;
  const oData = outImage.data;
  const [a, b, c, d, e, f, g, i] = h;

  for (let y = 0; y < outHeight; y++) {
    for (let x = 0; x < outWidth; x++) {
      const denom = g * x + i * y + 1;
      const sx = (a * x + b * y + c) / denom;
      const sy = (d * x + e * y + f) / denom;
      const px = sx < 0 ? 0 : sx >= sw ? sw - 1 : Math.round(sx);
      const py = sy < 0 ? 0 : sy >= sh ? sh - 1 : Math.round(sy);
      const srcIdx = (py * sw + px) * 4;
      const dstIdx = (y * outWidth + x) * 4;
      oData[dstIdx] = sData[srcIdx];
      oData[dstIdx + 1] = sData[srcIdx + 1];
      oData[dstIdx + 2] = sData[srcIdx + 2];
      oData[dstIdx + 3] = 255;
    }
  }
  outCtx.putImageData(outImage, 0, 0);
  return output;
}

/** Convenience used in tests / debugging: map a destination pixel back to source. */
export function mapDestinationToSource(
  outWidth: number,
  outHeight: number,
  corners: Point[],
  point: Point,
): Point {
  const rect: Point[] = [
    { x: 0, y: 0 },
    { x: outWidth, y: 0 },
    { x: outWidth, y: outHeight },
    { x: 0, y: outHeight },
  ];
  return mapPoint(computeHomography(rect, corners), point);
}

/** Burn black redaction rectangles into a fresh canvas (no source metadata carried over). */
export function burnRedactions(source: HTMLCanvasElement, boxes: RedactionBox[]): HTMLCanvasElement {
  const canvas = makeCanvas(source.width, source.height);
  const ctx = getContext(canvas);
  ctx.drawImage(source, 0, 0);
  ctx.fillStyle = "#000000";
  for (const raw of boxes) {
    const box = clampBox(raw, source.width, source.height);
    ctx.fillRect(Math.floor(box.x), Math.floor(box.y), Math.ceil(box.w), Math.ceil(box.h));
  }
  return canvas;
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

export interface CompressedImage {
  blob: Blob;
  mimeType: "image/webp" | "image/png";
  quality: number | null;
  scale: number;
  attempts: number;
  width: number;
  height: number;
}

/**
 * Re-encodes a fresh canvas as WebP (preferred) or PNG under 1.2 MB.
 * Fresh canvas export strips EXIF/GPS/timestamp metadata by construction.
 */
export async function exportCompressedImage(
  redactedSource: HTMLCanvasElement,
  boxes: RedactionBox[],
  maxBytes = MAX_UPLOAD_BYTES,
): Promise<CompressedImage> {
  const base = burnRedactions(redactedSource, boxes);
  const scales = [1, 0.85, 0.72, 0.6, 0.48, 0.38];
  const webpQualities = [0.92, 0.85, 0.78, 0.7, 0.62, 0.54, 0.46, 0.38, 0.3];
  let attempts = 0;

  for (const scale of scales) {
    const width = Math.max(1, Math.round(base.width * scale));
    const height = Math.max(1, Math.round(base.height * scale));
    const canvas = scale === 1 ? base : makeCanvas(width, height);
    if (scale !== 1) {
      const ctx = getContext(canvas);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(base, 0, 0, width, height);
    }
    for (const quality of webpQualities) {
      attempts += 1;
      const blob = await canvasToBlob(canvas, "image/webp", quality);
      if (blob && blob.type === "image/webp" && blob.size <= maxBytes) {
        return { blob, mimeType: "image/webp", quality, scale, attempts, width, height };
      }
    }
    attempts += 1;
    const png = await canvasToBlob(canvas, "image/png");
    if (png && png.size <= maxBytes) {
      return { blob: png, mimeType: "image/png", quality: null, scale, attempts, width, height };
    }
  }
  throw new Error("Unable to compress the redacted ECG below 1.2 MB. Crop tighter or use a smaller capture.");
}

export function formatBytesClient(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
