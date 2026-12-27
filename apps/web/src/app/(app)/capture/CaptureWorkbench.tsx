"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronDown,
  Crop,
  Image as ImageIcon,
  Loader2,
  LockKeyhole,
  RotateCw,
  ScanLine,
  ShieldCheck,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import {
  clampBox,
  clampPoint,
  clampCorners,
  defaultCorners,
  defaultRedactionBoxes,
  isConvexQuad,
  normalizeBox,
  rotatePointInCanvas,
  type Point,
  type RedactionBox,
} from "@/lib/geometry";
import {
  cornersAreDefault,
  decodeImageBlob,
  exportCompressedImage,
  formatBytesClient,
  rotateCanvas,
  warpPerspective,
} from "@/lib/image-client";

const SAMPLES = [
  { file: "normal_sinus.png", label: "Normal sinus", hint: "Routine" },
  { file: "af_irregular.png", label: "AF irregular", hint: "Prompt" },
  { file: "urgent_stemi.png", label: "ST elevation", hint: "Urgent" },
  { file: "artifact_clipped.png", label: "Clipped artifact", hint: "Quality fail" },
];

export function CaptureWorkbench() {
  const router = useRouter();
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const viewCanvasRef = useRef<HTMLCanvasElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const cornerIdxRef = useRef<number | null>(null);
  const draftStartRef = useRef<Point | null>(null);

  const [workingCanvas, setWorkingCanvas] = useState<HTMLCanvasElement | null>(null);
  const [sourceLabel, setSourceLabel] = useState<string | null>(null);
  const [loadingSource, setLoadingSource] = useState(false);
  const [frameOpen, setFrameOpen] = useState(false);
  const [rotation, setRotation] = useState(0);
  const [corners, setCorners] = useState<Point[]>([]);
  const [boxes, setBoxes] = useState<RedactionBox[]>([]);
  const [draftBox, setDraftBox] = useState<RedactionBox | null>(null);
  const [draggingCorner, setDraggingCorner] = useState<number | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const width = workingCanvas?.width ?? 0;
  const height = workingCanvas?.height ?? 0;

  useEffect(() => {
    const view = viewCanvasRef.current;
    if (!view || !workingCanvas) return;
    view.width = workingCanvas.width;
    view.height = workingCanvas.height;
    const ctx = view.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, view.width, view.height);
      ctx.drawImage(workingCanvas, 0, 0);
    }
  }, [workingCanvas]);

  async function loadBlob(blob: Blob, label: string) {
    setLoadingSource(true);
    setError(null);
    setProgress(null);
    try {
      const canvas = await decodeImageBlob(blob);
      setSourceLabel(label);
      setRotation(0);
      setFrameOpen(false);
      setCorners(defaultCorners(canvas.width, canvas.height));
      setBoxes(defaultRedactionBoxes(canvas.width, canvas.height));
      setDraftBox(null);
      setDraggingCorner(null);
      setConfirmed(false);
      setWorkingCanvas(canvas);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to open that file. Try a JPEG, PNG, WebP, or PDF.");
    } finally {
      setLoadingSource(false);
    }
  }

  async function handleFile(file: File | undefined, label: string) {
    if (!file) return;
    await loadBlob(file, label);
  }

  async function handleSample(file: string, label: string) {
    setLoadingSource(true);
    setError(null);
    try {
      const response = await fetch(`/samples/${file}`, { cache: "no-store" });
      if (!response.ok) throw new Error("Sample strip is unavailable.");
      await loadBlob(await response.blob(), `Sample · ${label}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sample strip is unavailable.");
      setLoadingSource(false);
    }
  }

  function clientToCanvas(clientX: number, clientY: number): Point {
    const wrapper = wrapperRef.current;
    if (!wrapper || !workingCanvas) return { x: 0, y: 0 };
    const rect = wrapper.getBoundingClientRect();
    const x = ((clientX - rect.left) / Math.max(1, rect.width)) * workingCanvas.width;
    const y = ((clientY - rect.top) / Math.max(1, rect.height)) * workingCanvas.height;
    return clampPoint({ x, y }, workingCanvas.width, workingCanvas.height);
  }

  function updateBoxes(next: RedactionBox[]) {
    setBoxes(next);
    setConfirmed(false);
  }

  function handleOverlayPointerDown(event: React.PointerEvent<SVGSVGElement>) {
    if (!workingCanvas || submitting) return;
    if (cornerIdxRef.current !== null) return;
    const point = clientToCanvas(event.clientX, event.clientY);
    draftStartRef.current = point;
    setDraftBox({ x: point.x, y: point.y, w: 0, h: 0 });
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function handleCornerPointerDown(index: number, event: React.PointerEvent<SVGCircleElement>) {
    if (!workingCanvas || submitting) return;
    event.stopPropagation();
    cornerIdxRef.current = index;
    setDraggingCorner(index);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function handleOverlayPointerMove(event: React.PointerEvent<SVGSVGElement>) {
    if (!workingCanvas) return;
    const point = clientToCanvas(event.clientX, event.clientY);
    if (frameOpen && cornerIdxRef.current !== null) {
      const index = cornerIdxRef.current;
      setCorners((prev) => prev.map((corner, i) => (i === index ? point : corner)));
      return;
    }
    if (!frameOpen && draftStartRef.current) {
      setDraftBox(normalizeBox(draftStartRef.current, point));
    }
  }

  function handleOverlayPointerUp(event: React.PointerEvent<SVGSVGElement>) {
    if (!workingCanvas) return;
    if (frameOpen && cornerIdxRef.current !== null) {
      cornerIdxRef.current = null;
      setDraggingCorner(null);
      return;
    }
    if (!frameOpen && draftStartRef.current) {
      const point = clientToCanvas(event.clientX, event.clientY);
      const box = clampBox(normalizeBox(draftStartRef.current, point), workingCanvas.width, workingCanvas.height);
      draftStartRef.current = null;
      setDraftBox(null);
      if (box.w >= 6 && box.h >= 6) {
        updateBoxes([...boxes, box]);
      }
    }
  }

  function handleOverlayPointerCancel() {
    cornerIdxRef.current = null;
    draftStartRef.current = null;
    setDraggingCorner(null);
    setDraftBox(null);
  }

  function handleApplyFraming() {
    if (!workingCanvas) return;
    setError(null);
    try {
      let next = workingCanvas;
      let mapped = corners.map((point) => ({ ...point }));
      const rotated = Math.abs(rotation) >= 0.05;
      if (rotated) {
        next = rotateCanvas(workingCanvas, rotation);
        mapped = corners.map((point) => rotatePointInCanvas(point, workingCanvas.width, workingCanvas.height, rotation));
      }
      mapped = clampCorners(mapped, next.width, next.height);
      if (!isConvexQuad(mapped)) {
        setError("Framing corners cross each other. Drag them into a four-sided outline around the ECG page.");
        return;
      }
      if (rotated || !cornersAreDefault(next, mapped)) {
        next = warpPerspective(next, mapped);
      }
      setWorkingCanvas(next);
      setCorners(defaultCorners(next.width, next.height));
      setRotation(0);
      setBoxes(defaultRedactionBoxes(next.width, next.height));
      setDraftBox(null);
      setConfirmed(false);
      setFrameOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to apply framing. Reset and try again.");
    }
  }

  function handleResetFraming() {
    if (!workingCanvas) return;
    setRotation(0);
    setCorners(defaultCorners(workingCanvas.width, workingCanvas.height));
    setError(null);
  }

  async function handleSubmit() {
    if (!workingCanvas || !confirmed || submitting || boxes.length === 0) return;
    setSubmitting(true);
    setError(null);
    setProgress("Burning redactions and compressing on this device…");
    try {
      const startedAt = performance.now();
      const exported = await exportCompressedImage(workingCanvas, boxes);
      const confirmedAt = new Date().toISOString();
      const compressionMs = Math.round(performance.now() - startedAt);
      const codec = exported.mimeType === "image/webp" ? `WebP q${exported.quality}` : "PNG";
      setProgress(
        `Re-encoded ${formatBytesClient(exported.blob.size)} (${codec}, ${compressionMs} ms) with metadata stripped. Running quality-gated triage…`,
      );

      const form = new FormData();
      const extension = exported.mimeType === "image/webp" ? "webp" : "png";
      form.append("image", exported.blob, `redacted-ecg.${extension}`);
      form.append("redaction_attestation", "true");
      form.append("redaction_confirmed_at", confirmedAt);
      form.append("client_processing_ms", String(compressionMs));

      const response = await fetch("/api/cases", { method: "POST", body: form });
      const payload = (await response.json().catch(() => null)) as
        | { case?: { id?: string }; error?: { message?: string; details?: unknown } }
        | null;
      if (!response.ok || !payload?.case?.id) {
        const details = payload?.error?.details;
        const detailText = Array.isArray(details) ? ` ${details.join(" ")}` : "";
        throw new Error((payload?.error?.message ?? "Upload failed. Please retry.") + detailText);
      }
      router.push(`/cases/${payload.case.id}`);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed. Please retry.");
      setProgress(null);
      setSubmitting(false);
    }
  }

  function startOver() {
    if (submitting) return;
    setWorkingCanvas(null);
    setSourceLabel(null);
    setBoxes([]);
    setCorners([]);
    setDraftBox(null);
    setConfirmed(false);
    setFrameOpen(false);
    setRotation(0);
    setError(null);
    setProgress(null);
  }

  const framingDirty =
    workingCanvas !== null && (Math.abs(rotation) >= 0.05 || !cornersAreDefault(workingCanvas, corners));

  return (
    <div className="space-y-5">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.09em] text-teal-700">On-device capture</p>
          <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-slate-900 sm:text-[28px]">
            Capture &amp; redact ECG
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-500">
            Frame the 12-lead strip, black out patient identifiers, then confirm before sending. Raw photos never
            leave this device — only a freshly re-encoded, redacted image is uploaded.
          </p>
        </div>
        <div className="inline-flex shrink-0 items-center gap-2 self-start rounded-full border border-teal-200 bg-teal-50 px-3 py-1.5 text-[12px] font-semibold text-teal-900 sm:self-auto">
          <ShieldCheck className="h-4 w-4 text-teal-700" aria-hidden="true" />
          Zero-PII boundary enforced here
        </div>
      </header>

      <input
        ref={uploadInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,application/pdf"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          void handleFile(file, "Uploaded file");
        }}
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          void handleFile(file, "Camera photo");
        }}
      />

      {error ? (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-[13px] font-medium text-red-800"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="flex-1">{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            aria-label="Dismiss error"
            className="cb-focus rounded-md p-0.5 text-red-500 hover:bg-red-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {!workingCanvas ? (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
          <section className="cb-card p-5 sm:p-8">
            <div className="rounded-2xl border-2 border-dashed border-slate-200 bg-slate-50/60 px-5 py-10 text-center sm:py-14">
              {loadingSource ? (
                <>
                  <Loader2 className="mx-auto h-9 w-9 animate-spin text-teal-700" aria-hidden="true" />
                  <p className="mt-4 text-sm font-semibold text-slate-700">Reading image on this device…</p>
                  <p className="mt-1 text-[12px] text-slate-500">Nothing has been uploaded.</p>
                </>
              ) : (
                <>
                  <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-teal-900 text-teal-200">
                    <ScanLine className="h-7 w-7" aria-hidden="true" />
                  </div>
                  <h2 className="mt-5 text-xl font-bold tracking-tight text-slate-900">Add a 12-lead ECG strip</h2>
                  <p className="mx-auto mt-2 max-w-md text-[13px] leading-relaxed text-slate-500">
                    Take a photo of the printed ECG, or upload a JPEG, PNG, WebP, or PDF. Everything is processed
                    locally in this browser tab — including PDF rendering and metadata stripping.
                  </p>
                  <div className="mt-6 flex flex-col justify-center gap-2.5 sm:flex-row">
                    <button
                      type="button"
                      onClick={() => cameraInputRef.current?.click()}
                      className="cb-focus inline-flex items-center justify-center gap-2 rounded-xl bg-teal-900 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-teal-950"
                    >
                      <Camera className="h-4 w-4" aria-hidden="true" />
                      Take photo
                    </button>
                    <button
                      type="button"
                      onClick={() => uploadInputRef.current?.click()}
                      className="cb-focus inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <Upload className="h-4 w-4" aria-hidden="true" />
                      Upload file
                    </button>
                  </div>
                  <p className="mt-4 text-[11.5px] text-slate-400">
                    Accepted: JPEG · PNG · WebP · PDF (first page) · max 1.2 MB after compression
                  </p>
                </>
              )}
            </div>

            <div className="mt-6">
              <div className="mb-2.5 flex items-center gap-2 text-[12px] font-bold uppercase tracking-[0.06em] text-slate-500">
                <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
                Or try a synthetic sample strip
              </div>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {SAMPLES.map((sample) => (
                  <button
                    key={sample.file}
                    type="button"
                    disabled={loadingSource}
                    onClick={() => void handleSample(sample.file, sample.label)}
                    className="cb-focus group rounded-xl border border-slate-200 bg-white p-3 text-left transition hover:border-teal-300 hover:bg-teal-50/40 disabled:opacity-60"
                  >
                    <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-600 group-hover:bg-teal-100 group-hover:text-teal-800">
                      <ScanLine className="h-4 w-4" aria-hidden="true" />
                    </div>
                    <div className="mt-2.5 text-[12.5px] font-semibold text-slate-800">{sample.label}</div>
                    <div className="mt-0.5 text-[11px] text-slate-500">{sample.hint}</div>
                  </button>
                ))}
              </div>
              <p className="mt-3 text-[11.5px] leading-relaxed text-slate-400">
                Samples are synthetic ECG strips with no real patient data, generated for demos and quality-gate tests.
              </p>
            </div>
          </section>

          <aside className="space-y-4">
            <div className="cb-card p-5">
              <h2 className="flex items-center gap-2 text-[15px] font-bold tracking-tight text-slate-900">
                <LockKeyhole className="h-4 w-4 text-teal-700" aria-hidden="true" />
                What stays on-device
              </h2>
              <ul className="mt-3 space-y-2.5 text-[12.5px] leading-relaxed text-slate-600">
                <li className="flex gap-2">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-teal-600" aria-hidden="true" />
                  Original photo, PDF page, EXIF, GPS, and camera timestamps.
                </li>
                <li className="flex gap-2">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-teal-600" aria-hidden="true" />
                  Anything you black out with the redaction boxes.
                </li>
                <li className="flex gap-2">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-teal-600" aria-hidden="true" />
                  The original file name — never displayed or uploaded.
                </li>
              </ul>
            </div>
            <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-5">
              <h2 className="flex items-center gap-2 text-[13.5px] font-bold text-amber-950">
                <AlertTriangle className="h-4 w-4 text-amber-700" aria-hidden="true" />
                Before you upload
              </h2>
              <p className="mt-1.5 text-[12px] leading-relaxed text-amber-950/75">
                Never include patient name, hospital number, date of birth, address, or phone number. A pre-highlighted
                header strip and footer strip are added automatically, but you must check the whole image.
              </p>
            </div>
          </aside>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_370px]">
          <section className="cb-card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 sm:px-5">
              <div className="min-w-0">
                <div className="truncate text-[13.5px] font-semibold text-slate-800">
                  {frameOpen ? "Drag corners to the ECG page edges" : "Drag on the ECG to add black redaction boxes"}
                </div>
                <div className="mt-0.5 text-[11.5px] text-slate-500">
                  {sourceLabel ?? "Capture"} · {width} × {height} px · {frameOpen ? "Framing mode" : "Redaction mode"}
                </div>
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-teal-50 px-2.5 py-1 text-[11px] font-semibold text-teal-800 ring-1 ring-inset ring-teal-200">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                Local canvas only
              </span>
            </div>

            <div className="cb-canvas-checker flex max-h-[64vh] min-h-[260px] items-center justify-center overflow-hidden p-3 sm:p-4">
              <div
                ref={wrapperRef}
                className="relative inline-block max-w-full rounded-lg shadow-sm ring-1 ring-slate-900/10"
                style={{ touchAction: "none" }}
              >
                <canvas
                  ref={viewCanvasRef}
                  className="block h-auto max-h-[58vh] w-auto max-w-full rounded-lg bg-white sm:max-h-[60vh]"
                />
                <svg
                  viewBox={`0 0 ${width} ${height}`}
                  preserveAspectRatio="none"
                  className="absolute inset-0 h-full w-full rounded-lg"
                  style={{ touchAction: "none", cursor: frameOpen ? "default" : "crosshair" }}
                  onPointerDown={handleOverlayPointerDown}
                  onPointerMove={handleOverlayPointerMove}
                  onPointerUp={handleOverlayPointerUp}
                  onPointerCancel={handleOverlayPointerCancel}
                  aria-label={frameOpen ? "Framing corner overlay" : "Redaction box overlay"}
                >
                  {!frameOpen ? (
                    <>
                      {boxes.map((box, index) => (
                        <rect
                          key={index}
                          x={box.x}
                          y={box.y}
                          width={box.w}
                          height={box.h}
                          fill="#000000"
                          fillOpacity={0.94}
                          stroke="#2dd4bf"
                          strokeWidth={2}
                          strokeDasharray="8 6"
                          vectorEffect="non-scaling-stroke"
                          pointerEvents="none"
                        />
                      ))}
                      {draftBox ? (
                        <rect
                          x={Math.min(draftBox.x, draftBox.x + draftBox.w)}
                          y={Math.min(draftBox.y, draftBox.y + draftBox.h)}
                          width={Math.abs(draftBox.w)}
                          height={Math.abs(draftBox.h)}
                          fill="#000000"
                          fillOpacity={0.55}
                          stroke="#fbbf24"
                          strokeWidth={2}
                          strokeDasharray="6 5"
                          vectorEffect="non-scaling-stroke"
                          pointerEvents="none"
                        />
                      ) : null}
                    </>
                  ) : (
                    <>
                      <polygon
                        points={corners.map((point) => `${point.x},${point.y}`).join(" ")}
                        fill="rgba(45,212,191,0.10)"
                        stroke="#0e7490"
                        strokeWidth={2}
                        strokeDasharray="9 6"
                        vectorEffect="non-scaling-stroke"
                        pointerEvents="none"
                      />
                      {corners.map((point, index) => {
                        const radius = Math.max(18, Math.min(width, height) * 0.028);
                        const active = draggingCorner === index;
                        return (
                          <g key={index}>
                            <circle
                              cx={point.x}
                              cy={point.y}
                              r={radius * 1.75}
                              fill="transparent"
                              style={{ cursor: "grab" }}
                              onPointerDown={(event) => handleCornerPointerDown(index, event)}
                            />
                            <circle
                              cx={point.x}
                              cy={point.y}
                              r={radius}
                              fill={active ? "#0e7490" : "#ffffff"}
                              stroke="#0e7490"
                              strokeWidth={Math.max(3, radius * 0.22)}
                              style={{ cursor: "grab" }}
                              pointerEvents="none"
                            />
                            <circle cx={point.x} cy={point.y} r={radius * 0.34} fill={active ? "#ffffff" : "#0e7490"} pointerEvents="none" />
                          </g>
                        );
                      })}
                    </>
                  )}
                </svg>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-4 py-3 sm:px-5">
              <div className="text-[11.5px] text-slate-500">
                {frameOpen
                  ? `Rotation ${rotation.toFixed(1)}° · page corners: 4 handles`
                  : `${boxes.length} redaction box${boxes.length === 1 ? "" : "es"} · ${width} × ${height} px`}
              </div>
              <button
                type="button"
                onClick={startOver}
                disabled={submitting}
                className="cb-focus inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[12px] font-semibold text-slate-500 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                Replace image
              </button>
            </div>
          </section>

          <aside className="space-y-4 lg:sticky lg:top-6 lg:self-start">
            <section className="cb-card overflow-hidden">
              <button
                type="button"
                onClick={() => {
                  if (submitting) return;
                  setFrameOpen((open) => !open);
                  setError(null);
                }}
                aria-expanded={frameOpen}
                className="cb-focus flex w-full items-center justify-between gap-3 px-5 py-4 text-left"
              >
                <div className="flex items-center gap-3">
                  <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
                    <Crop className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div>
                    <div className="text-[13.5px] font-bold text-slate-900">
                      {frameOpen ? "Deskew & framing" : "Deskew, rotate & crop"}
                    </div>
                    <div className="text-[11.5px] text-slate-500">
                      {frameOpen ? "Adjust then apply to return to redaction" : "Optional perspective correction"}
                    </div>
                  </div>
                </div>
                <ChevronDown
                  className={`h-4 w-4 shrink-0 text-slate-400 transition ${frameOpen ? "rotate-180" : ""}`}
                  aria-hidden="true"
                />
              </button>

              {frameOpen ? (
                <div className="space-y-4 border-t border-slate-100 px-5 py-4">
                  <div>
                    <div className="flex items-center justify-between text-[12px] font-semibold text-slate-700">
                      <label htmlFor="rotation" className="flex items-center gap-1.5">
                        <RotateCw className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                        Rotation
                      </label>
                      <span className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[11.5px] text-slate-700">
                        {rotation > 0 ? "+" : ""}
                        {rotation.toFixed(1)}°
                      </span>
                    </div>
                    <input
                      id="rotation"
                      type="range"
                      min={-12}
                      max={12}
                      step={0.5}
                      value={rotation}
                      onChange={(event) => {
                        setRotation(Number(event.target.value));
                        setConfirmed(false);
                      }}
                      className="mt-3 w-full accent-teal-700"
                    />
                    <div className="mt-1 flex justify-between text-[10.5px] font-medium text-slate-400">
                      <span>−12°</span>
                      <span>0°</span>
                      <span>+12°</span>
                    </div>
                  </div>
                  <p className="rounded-xl bg-slate-50 px-3 py-2.5 text-[11.5px] leading-relaxed text-slate-500">
                    Drag the four teal handles on the image to the corners of the ECG paper to correct perspective.
                    Applying framing resets redaction boxes to the new header/footer strips.
                  </p>
                  <div className="flex flex-col gap-2">
                    <button
                      type="button"
                      onClick={handleApplyFraming}
                      disabled={!framingDirty || submitting}
                      className="cb-focus inline-flex items-center justify-center gap-2 rounded-xl bg-teal-900 px-3.5 py-2.5 text-[13px] font-semibold text-white hover:bg-teal-950 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Crop className="h-4 w-4" aria-hidden="true" />
                      Apply framing
                    </button>
                    <button
                      type="button"
                      onClick={handleResetFraming}
                      disabled={submitting}
                      className="cb-focus inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-[12.5px] font-semibold text-slate-600 hover:bg-slate-50"
                    >
                      Reset handles &amp; rotation
                    </button>
                  </div>
                </div>
              ) : null}
            </section>

            <section className="cb-card p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-[13.5px] font-bold text-slate-900">Redact patient identifiers</h2>
                  <p className="mt-0.5 text-[11.5px] leading-relaxed text-slate-500">
                    Auto strips cover the top header and a narrow footer. Drag anywhere on the image to add more boxes.
                  </p>
                </div>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-600">
                  {boxes.length}
                </span>
              </div>

              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => updateBoxes(defaultRedactionBoxes(width, height))}
                  disabled={submitting}
                  className="cb-focus inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <ShieldCheck className="h-3.5 w-3.5 text-teal-700" aria-hidden="true" />
                  Restore auto strips
                </button>
                <button
                  type="button"
                  onClick={() => updateBoxes(boxes.slice(0, -1))}
                  disabled={boxes.length === 0 || submitting}
                  className="cb-focus inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                >
                  <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Undo
                </button>
                <button
                  type="button"
                  onClick={() => updateBoxes([])}
                  disabled={boxes.length === 0 || submitting}
                  className="cb-focus inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Clear all
                </button>
              </div>

              {boxes.length > 0 ? (
                <ul className="mt-3 max-h-36 space-y-1.5 overflow-y-auto pr-1 cb-scroll">
                  {boxes.map((box, index) => (
                    <li
                      key={index}
                      className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-1.5"
                    >
                      <span className="text-[11.5px] font-medium text-slate-600">
                        <span className="font-bold text-slate-800">Region {index + 1}</span> ·{" "}
                        {Math.round(box.w)} × {Math.round(box.h)} px
                      </span>
                      <button
                        type="button"
                        aria-label={`Remove redaction region ${index + 1}`}
                        disabled={submitting}
                        onClick={() => updateBoxes(boxes.filter((_, i) => i !== index))}
                        className="cb-focus rounded-md p-1 text-slate-400 hover:bg-white hover:text-red-600 disabled:opacity-40"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] font-medium text-amber-900">
                  No redaction boxes remain. Draw at least one black box over the identifier area.
                </p>
              )}
            </section>

            <section className={`cb-card p-5 ${confirmed ? "ring-1 ring-teal-200" : ""}`}>
              <div className="flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-teal-900 text-[11px] font-bold text-teal-100">
                  3
                </span>
                <h2 className="text-[13.5px] font-bold text-slate-900">Attest &amp; run triage</h2>
              </div>

              <label
                htmlFor="redaction-confirm"
                className={`mt-3.5 flex cursor-pointer gap-3 rounded-xl border p-3.5 transition ${
                  confirmed ? "border-teal-300 bg-teal-50/60" : "border-slate-200 bg-slate-50/70 hover:border-slate-300"
                }`}
              >
                <input
                  id="redaction-confirm"
                  type="checkbox"
                  checked={confirmed}
                  disabled={submitting}
                  onChange={(event) => setConfirmed(event.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300"
                />
                <span className="text-[12px] leading-relaxed text-slate-700">
                  I have checked the full image and permanently blacked out all patient identifiers — including name,
                  hospital/record number, date of birth, age, sex where identifying, address, phone, and facility
                  details.
                </span>
              </label>

              <button
                type="button"
                onClick={() => void handleSubmit()}
                disabled={!confirmed || boxes.length === 0 || submitting}
                className="cb-focus mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-teal-900 px-4 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-teal-950 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600 disabled:shadow-none"
              >
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <ScanLine className="h-4 w-4" aria-hidden="true" />
                )}
                {submitting ? "Running quality gate…" : "Run quality-gated triage"}
              </button>

              <div aria-live="polite" className="mt-3 min-h-[18px]">
                {progress ? (
                  <p className="flex items-start gap-2 text-[11.5px] leading-relaxed text-teal-800">
                    <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />
                    {progress}
                  </p>
                ) : (
                  <p className="text-[11.5px] leading-relaxed text-slate-500">
                    {confirmed
                      ? "Re-encodes a fresh image under 1.2 MB with metadata stripped, then runs the privacy gate and triage."
                      : "The triage button unlocks only after you attest that identifiers are redacted."}
                  </p>
                )}
              </div>
              <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-slate-400">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                Automated output is decision support only and always requires clinician sign-off.
              </p>
            </section>
          </aside>
        </div>
      )}
    </div>
  );
}
