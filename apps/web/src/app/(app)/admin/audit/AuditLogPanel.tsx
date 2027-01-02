"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Download, Loader2, RefreshCw, ScrollText } from "lucide-react";
import type { AuditEventView } from "@/lib/audit";
import { auditEventLabel, AUDIT_EVENT_OPTIONS } from "@/lib/audit-labels";
import { formatUtc, roleLabel, shortCaseId } from "@/lib/clinical";

interface ApiErrorShape {
  error?: { code?: string; message?: string };
}

function errorMessage(payload: unknown, fallback: string): string {
  if (payload && typeof payload === "object") {
    const err = (payload as ApiErrorShape).error;
    if (err && typeof err.message === "string") return err.message;
  }
  return fallback;
}

function formatMetadataValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null) return "null";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

const PAGE_SIZE = 50;

export function AuditLogPanel({ facilityCode }: { facilityCode: string }) {
  const [events, setEvents] = useState<AuditEventView[] | null>(null);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [filter, setFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const requestSeq = useRef(0);

  const load = useCallback(
    async (before?: string) => {
      const seq = ++requestSeq.current;
      const append = Boolean(before);
      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
        setEvents(null);
        setNextBefore(null);
      }
      setError(null);

      const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
      if (filter !== "all") params.set("event_type", filter);
      if (before) params.set("before", before);

      try {
        const response = await fetch(`/api/admin/audit?${params.toString()}`, { cache: "no-store" });
        const payload = (await response.json().catch(() => null)) as
          | ({ events?: AuditEventView[]; next_before?: string | null } & ApiErrorShape)
          | null;
        if (seq !== requestSeq.current) return;
        if (!response.ok || !payload || !Array.isArray(payload.events)) {
          setError(errorMessage(payload, "Unable to load the audit trail right now."));
          return;
        }
        setEvents((current) => (append ? [...(current ?? []), ...payload.events!] : payload.events!));
        setNextBefore(payload.next_before ?? null);
      } catch {
        if (seq !== requestSeq.current) return;
        setError("Network error. Unable to load the audit trail.");
      } finally {
        if (seq === requestSeq.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [filter],
  );

  useEffect(() => {
    void load();
  }, [load]);

  async function handleExport() {
    if (exporting) return;
    setExporting(true);
    setNotice(null);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (filter !== "all") params.set("event_type", filter);
      const query = params.toString();
      const response = await fetch(`/api/admin/audit/export${query ? `?${query}` : ""}`, {
        cache: "no-store",
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as ApiErrorShape | null;
        throw new Error(errorMessage(payload, "Unable to export the audit trail."));
      }
      const blob = await response.blob();
      const disposition = response.headers.get("content-disposition") ?? "";
      const match = /filename="([^"]+)"/.exec(disposition);
      const filename = match?.[1] ?? `cardiobridge-audit-${facilityCode}.csv`;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      const truncated = response.headers.get("x-audit-export-truncated") === "true";
      const rowCount = Math.max(0, (await blob.text()).split("\r\n").filter(Boolean).length - 1);
      setNotice(
        truncated
          ? `Exported ${rowCount} events (capped at 5,000) to ${filename}.`
          : `Exported ${rowCount} event${rowCount === 1 ? "" : "s"} to ${filename}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to export the audit trail.");
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.09em] text-teal-700">
            {facilityCode} · Facility administration
          </p>
          <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-slate-900 sm:text-[28px]">
            Audit trail
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-500">
            Read-only history of clinical, handoff, sign-in, and account events at your facility. Records are
            de-identified and append-only; database triggers reject updates and deletes.
          </p>
        </div>
        <div className="inline-flex shrink-0 items-center gap-2 self-start rounded-xl border border-teal-100 bg-teal-50 px-3 py-2 text-[12px] font-semibold text-teal-900 sm:self-auto">
          <ScrollText className="h-4 w-4" aria-hidden="true" />
          Immutable log
        </div>
      </header>

      {error ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-[12.5px] font-medium text-red-800"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {error}
        </div>
      ) : null}

      {notice ? (
        <div
          role="status"
          className="flex items-start gap-2 rounded-xl border border-teal-100 bg-teal-50 px-4 py-3 text-[12.5px] font-medium text-teal-900"
        >
          <Download className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {notice}
        </div>
      ) : null}

      <section className="cb-card overflow-hidden" aria-labelledby="audit-events-heading">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div>
            <h2 id="audit-events-heading" className="text-[15px] font-bold tracking-tight text-slate-900">
              Facility events
            </h2>
            <p className="mt-0.5 text-[12px] text-slate-500">
              Newest first. Only events attributable to {facilityCode} cases or clinicians are shown.
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label htmlFor="audit-event-filter" className="block text-[11px] font-semibold text-slate-600">
                Event type
              </label>
              <select
                id="audit-event-filter"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                disabled={loading && !events}
                className="cb-focus mt-1 w-full min-w-[190px] rounded-xl border border-slate-200 bg-white px-3 py-2 text-[12.5px] font-medium text-slate-700 sm:w-auto"
              >
                <option value="all">All events</option>
                {AUDIT_EVENT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={() => void handleExport()}
              disabled={exporting || (loading && !events)}
              title="Download matching events as CSV (up to 5,000 rows)"
              className="cb-focus inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-[12px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {exporting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {exporting ? "Exporting…" : "Export CSV"}
            </button>
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              className="cb-focus inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-[12px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
              Refresh
            </button>
          </div>
        </div>

        {loading && !events ? (
          <div className="flex items-center gap-2 px-5 py-8 text-[12.5px] text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            Loading audit events…
          </div>
        ) : !events || events.length === 0 ? (
          <p className="px-5 py-8 text-[12.5px] text-slate-500">
            No audit events match this filter for your facility.
          </p>
        ) : (
          <>
            <ul className="divide-y divide-slate-100">
              {events.map((event) => {
                const metadata = Object.entries(event.metadata ?? {});
                return (
                  <li
                    key={event.id}
                    data-testid="audit-row"
                    data-event-type={event.event_type}
                    className="px-5 py-4"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13.5px] font-bold text-slate-900">
                        {auditEventLabel(event.event_type)}
                      </span>
                      <code className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] text-slate-600">
                        {event.event_type}
                      </code>
                      {event.case_id ? (
                        <span className="rounded-md bg-teal-50 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-teal-800 ring-1 ring-inset ring-teal-100">
                          {shortCaseId(event.case_id)}
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px] text-slate-500">
                      <span>{formatUtc(event.created_at)}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {event.actor_name
                          ? `${event.actor_name}${
                              event.actor_role ? ` (${roleLabel(event.actor_role)})` : ""
                            }`
                          : event.case_id
                            ? "Public handoff / system"
                            : "System"}
                      </span>
                    </div>
                    {metadata.length > 0 ? (
                      <details className="mt-2 text-[11.5px] text-slate-500">
                        <summary className="cb-focus cursor-pointer select-none font-semibold text-slate-600">
                          Details ({metadata.length})
                        </summary>
                        <dl className="mt-2 grid gap-x-4 gap-y-1 rounded-lg border border-slate-200 bg-slate-50/70 p-2.5 sm:grid-cols-[minmax(110px,auto)_1fr]">
                          {metadata.map(([key, value]) => (
                            <div key={key} className="contents">
                              <dt className="font-mono text-[10.5px] font-semibold text-slate-500">{key}</dt>
                              <dd className="break-all font-mono text-[10.5px] text-slate-700">
                                {formatMetadataValue(value)}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      </details>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-5 py-3.5">
              <p className="text-[11.5px] text-slate-500">
                Showing {events.length} event{events.length === 1 ? "" : "s"}
                {nextBefore ? " · more available" : ""}
              </p>
              {nextBefore ? (
                <button
                  type="button"
                  onClick={() => void load(nextBefore)}
                  disabled={loadingMore}
                  className="cb-focus inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-[12px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                >
                  {loadingMore ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
                  {loadingMore ? "Loading…" : "Load more"}
                </button>
              ) : null}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
