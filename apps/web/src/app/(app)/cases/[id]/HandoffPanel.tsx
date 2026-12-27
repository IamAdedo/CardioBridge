"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Ban,
  Check,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Link2,
  Loader2,
  LockKeyhole,
  Plus,
  ShieldCheck,
} from "lucide-react";
import { formatRelativeFuture, formatUtc, shortCaseId } from "@/lib/clinical";
import type { HandoffLinkView } from "@/lib/types";

const TTL_OPTIONS = [
  { hours: 1, label: "1 hour" },
  { hours: 6, label: "6 hours" },
  { hours: 12, label: "12 hours" },
  { hours: 24, label: "24 hours (default)" },
  { hours: 48, label: "48 hours" },
  { hours: 72, label: "72 hours" },
];

const STATUS_STYLES: Record<HandoffLinkView["status"], string> = {
  active: "bg-emerald-50 text-emerald-800 ring-emerald-200",
  expired: "bg-slate-100 text-slate-600 ring-slate-200",
  revoked: "bg-red-50 text-red-800 ring-red-200",
};

function absoluteUrl(url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  if (typeof window !== "undefined") return `${window.location.origin}${url}`;
  return url;
}

export function HandoffPanel({ caseId, signedOff }: { caseId: string; signedOff: boolean }) {
  const [links, setLinks] = useState<HandoffLinkView[]>([]);
  const [linksLoading, setLinksLoading] = useState(false);
  const [ttlHours, setTtlHours] = useState(24);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<{ id: string; url: string; expires_at: string } | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [copied, setCopied] = useState<"none" | "created" | string>("none");
  const [error, setError] = useState<string | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadLinks = useCallback(async () => {
    if (!signedOff) return;
    setLinksLoading(true);
    try {
      const response = await fetch(`/api/cases/${caseId}/handoff`, { cache: "no-store" });
      const payload = (await response.json().catch(() => null)) as { links?: HandoffLinkView[] } | null;
      if (response.ok && payload?.links) setLinks(payload.links);
    } catch {
      // non-fatal; user can retry by reloading
    } finally {
      setLinksLoading(false);
    }
  }, [caseId, signedOff]);

  useEffect(() => {
    void loadLinks();
  }, [loadLinks]);

  useEffect(() => {
    return () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    };
  }, []);

  async function handleDownloadPdf() {
    if (pdfBusy) return;
    setPdfBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/cases/${caseId}/pdf`, { cache: "no-store" });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(payload?.error?.message ?? "Unable to export the PDF. Please retry.");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `CardioBridge-${shortCaseId(caseId)}.pdf`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to export the PDF.");
    } finally {
      setPdfBusy(false);
    }
  }

  async function handleCreateLink() {
    if (creating) return;
    setCreating(true);
    setError(null);
    try {
      const response = await fetch(`/api/cases/${caseId}/handoff`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ttl_hours: ttlHours }),
      });
      const payload = (await response.json().catch(() => null)) as
        | { link?: HandoffLinkView; url?: string; token?: string; error?: { message?: string } }
        | null;
      if (!response.ok || !payload?.link || !payload.url) {
        throw new Error(payload?.error?.message ?? "Unable to create a handoff link. Please retry.");
      }
      setCreated({ id: payload.link.id, url: absoluteUrl(payload.url), expires_at: payload.link.expires_at });
      setLinks((prev) => [payload.link as HandoffLinkView, ...prev.filter((link) => link.id !== payload.link?.id)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to create a handoff link.");
    } finally {
      setCreating(false);
    }
  }

  async function handleRevoke(linkId: string) {
    if (revokingId) return;
    setRevokingId(linkId);
    setError(null);
    try {
      const response = await fetch(`/api/cases/${caseId}/handoff/${linkId}/revoke`, { method: "POST" });
      const payload = (await response.json().catch(() => null)) as
        | { link?: HandoffLinkView; error?: { message?: string } }
        | null;
      if (!response.ok || !payload?.link) {
        throw new Error(payload?.error?.message ?? "Unable to revoke the link.");
      }
      const updated = payload.link;
      setLinks((prev) => prev.map((link) => (link.id === linkId ? updated : link)));
      setCreated((prev) => (prev && prev.id === linkId ? null : prev));
      if (copied === linkId) setCopied("none");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to revoke the link.");
    } finally {
      setRevokingId(null);
    }
  }

  async function handleCopy(url: string, key: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(key);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied("none"), 2200);
    } catch {
      setError("Clipboard is unavailable. Select and copy the link manually.");
    }
  }

  if (!signedOff) {
    return (
      <section className="cb-card border-slate-200 p-5" aria-label="Handoff and export locked">
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-500">
            <LockKeyhole className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h2 className="text-[15px] font-bold tracking-tight text-slate-900">Handoff &amp; export locked</h2>
            <p className="mt-1 max-w-2xl text-[12.5px] leading-relaxed text-slate-500">
              Complete clinician verification and sign off above to unlock the consult PDF and expiring read-only
              handoff links. Unsigned AI output can never be shared.
            </p>
          </div>
        </div>
      </section>
    );
  }

  return (
    <div className="space-y-4" id="handoff">
      {error ? (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-[12.5px] font-medium text-red-800">
          {error}
        </div>
      ) : null}

      <section className="grid gap-4 lg:grid-cols-2">
        <div className="cb-card p-5">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal-900 text-teal-200">
              <FileText className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 className="text-[15px] font-bold tracking-tight text-slate-900">Consult handoff PDF</h2>
              <p className="mt-1 text-[12.5px] leading-relaxed text-slate-500">
                Single structured report with the redacted ECG, verified intervals, triage rationale, guideline notes,
                clinician attestation, and disclaimer.
              </p>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void handleDownloadPdf()}
              disabled={pdfBusy}
              className="cb-focus inline-flex items-center gap-2 rounded-xl bg-teal-900 px-4 py-2.5 text-[13px] font-semibold text-white hover:bg-teal-950 disabled:opacity-60"
            >
              {pdfBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Download className="h-4 w-4" aria-hidden="true" />}
              {pdfBusy ? "Generating PDF…" : "Download consult PDF"}
            </button>
            <span className="text-[11.5px] text-slate-500">Signed-off cases only · A4 print-ready</span>
          </div>
        </div>

        <div className="cb-card p-5">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal-50 text-teal-700">
              <Link2 className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 className="text-[15px] font-bold tracking-tight text-slate-900">Expiring read-only link</h2>
              <p className="mt-1 text-[12.5px] leading-relaxed text-slate-500">
                Share this verified handoff with a remote cardiologist. Links stop working automatically at expiry and
                can be revoked instantly.
              </p>
            </div>
          </div>
          <div className="mt-4 flex flex-col gap-2 sm:flex-row">
            <label htmlFor="handoff-ttl" className="sr-only">
              Link lifetime
            </label>
            <select
              id="handoff-ttl"
              value={ttlHours}
              onChange={(event) => setTtlHours(Number(event.target.value))}
              disabled={creating}
              className="cb-focus rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-[13px] font-medium text-slate-700"
            >
              {TTL_OPTIONS.map((option) => (
                <option key={option.hours} value={option.hours}>
                  Expires in {option.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void handleCreateLink()}
              disabled={creating}
              className="cb-focus inline-flex items-center justify-center gap-2 rounded-xl bg-teal-900 px-4 py-2.5 text-[13px] font-semibold text-white hover:bg-teal-950 disabled:opacity-60"
            >
              {creating ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />}
              {creating ? "Creating…" : "Create link"}
            </button>
          </div>
          {created ? (
            <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[12px] font-bold text-emerald-900">New link — copy now (shown once)</div>
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-800">
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                  {formatRelativeFuture(created.expires_at)}
                </div>
              </div>
              <div className="mt-2 flex items-center gap-2">
                <input
                  readOnly
                  value={created.url}
                  aria-label="New handoff link"
                  onFocus={(event) => event.currentTarget.select()}
                  className="cb-focus min-w-0 flex-1 rounded-lg border border-emerald-200 bg-white px-2.5 py-2 font-mono text-[11px] text-slate-700"
                />
                <button
                  type="button"
                  onClick={() => void handleCopy(created.url, "created")}
                  className="cb-focus inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-emerald-800 px-2.5 py-2 text-[12px] font-semibold text-white hover:bg-emerald-900"
                >
                  {copied === "created" ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                  {copied === "created" ? "Copied" : "Copy"}
                </button>
                <a
                  href={created.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Open handoff link in a new tab"
                  className="cb-focus inline-flex shrink-0 items-center justify-center rounded-lg border border-emerald-200 bg-white p-2 text-emerald-800 hover:bg-emerald-50"
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              </div>
              <p className="mt-2 text-[11px] leading-relaxed text-emerald-900/75">
                Only a hash of this token is stored. After {formatUtc(created.expires_at)} the link returns 410 Gone
                with zero image bytes.
              </p>
            </div>
          ) : null}
        </div>
      </section>

      <section className="cb-card overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div>
            <h2 className="text-[15px] font-bold tracking-tight text-slate-900">Handoff links</h2>
            <p className="mt-0.5 text-[12px] text-slate-500">Access is logged in the de-identified audit trail</p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-teal-50 px-2.5 py-1 text-[11px] font-semibold text-teal-800 ring-1 ring-inset ring-teal-200">
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            {links.filter((link) => link.status === "active").length} active
          </span>
        </div>
        {linksLoading ? (
          <div className="flex items-center gap-2 px-5 py-6 text-[12.5px] text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            Loading links…
          </div>
        ) : links.length === 0 ? (
          <p className="px-5 py-6 text-[12.5px] text-slate-500">
            No handoff links have been created for this case. Create one above with a short expiry window.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {links.map((link) => (
              <li key={link.id} className="flex flex-col gap-3 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-bold uppercase tracking-[0.04em] ring-1 ring-inset ${STATUS_STYLES[link.status]}`}>
                      {link.status}
                    </span>
                    <span className="font-mono text-[11.5px] text-slate-500">link {link.id.slice(0, 8)}</span>
                  </div>
                  <div className="mt-1.5 text-[12px] text-slate-600">
                    {link.status === "active"
                      ? `Expires ${formatUtc(link.expires_at)} (${formatRelativeFuture(link.expires_at)})`
                      : link.status === "revoked"
                        ? `Revoked ${formatUtc(link.revoked_at)}`
                        : `Expired ${formatUtc(link.expires_at)}`}
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-slate-400">
                    Created {formatUtc(link.created_at)} · {link.access_count} access{link.access_count === 1 ? "" : "es"}
                    {link.last_accessed_at ? ` · last ${formatUtc(link.last_accessed_at)}` : ""}
                  </div>
                </div>
                {link.status === "active" ? (
                  <button
                    type="button"
                    onClick={() => void handleRevoke(link.id)}
                    disabled={revokingId === link.id}
                    className="cb-focus inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-2 text-[12px] font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60"
                  >
                    {revokingId === link.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    Revoke link
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
