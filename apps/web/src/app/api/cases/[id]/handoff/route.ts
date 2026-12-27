import { getSessionUser } from "@/lib/auth";
import { getCaseForUser, writeAudit } from "@/lib/cases";
import { query } from "@/lib/db";
import { jsonError, jsonOk, readJsonBody } from "@/lib/http";
import { generateOpaqueToken, hashToken } from "@/lib/privacy-server";
import type { HandoffLinkView } from "@/lib/types";

interface CreateHandoffBody {
  ttl_hours?: unknown;
}

function classify(row: {
  expires_at: Date | string;
  revoked_at: Date | string | null;
}): HandoffLinkView["status"] {
  if (row.revoked_at) return "revoked";
  const expires = new Date(row.expires_at).getTime();
  return expires <= Date.now() ? "expired" : "active";
}

function toView(row: {
  id: string;
  expires_at: Date | string;
  revoked_at: Date | string | null;
  created_at: Date | string;
  last_accessed_at: Date | string | null;
  access_count: number;
}): HandoffLinkView {
  return {
    id: row.id,
    expires_at: new Date(row.expires_at).toISOString(),
    revoked_at: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
    created_at: new Date(row.created_at).toISOString(),
    last_accessed_at: row.last_accessed_at ? new Date(row.last_accessed_at).toISOString() : null,
    access_count: row.access_count,
    status: classify(row),
  };
}

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthenticated", "Sign in to continue.");
  const { id } = await context.params;
  try {
    const found = await getCaseForUser(id, user);
    if (!found) return jsonError(404, "not_found", "Case not found.");
    const result = await query<{
      id: string;
      expires_at: Date;
      revoked_at: Date | null;
      created_at: Date;
      last_accessed_at: Date | null;
      access_count: number;
    }>(
      `select id, expires_at, revoked_at, created_at, last_accessed_at, access_count
         from handoff_links where case_id = $1 order by created_at desc`,
      [id],
    );
    return jsonOk({ links: result.rows.map(toView) });
  } catch (error) {
    console.error("list handoff links failed", error instanceof Error ? error.message : error);
    return jsonError(500, "server_error", "Unable to load handoff links.");
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "unauthenticated", "Sign in to continue.");
  const { id } = await context.params;
  try {
    const found = await getCaseForUser(id, user);
    if (!found) return jsonError(404, "not_found", "Case not found.");
    if (found.status !== "signed_off") {
      return jsonError(409, "not_signed_off", "Sign off the case before creating a consult handoff link.");
    }

    const body = await readJsonBody<CreateHandoffBody>(request);
    const envDefault = Number(process.env.HANDOFF_TTL_HOURS ?? 24);
    const fallbackTtl = Number.isFinite(envDefault) && envDefault > 0 ? envDefault : 24;
    const rawTtl = body?.ttl_hours;
    const requestedTtl = typeof rawTtl === "number" ? rawTtl : typeof rawTtl === "string" ? Number(rawTtl) : fallbackTtl;
    if (!Number.isFinite(requestedTtl)) {
      return jsonError(400, "invalid_ttl", "TTL must be a number of hours between 1 and 168.");
    }
    const ttlHours = Math.min(168, Math.max(1, Math.round(requestedTtl)));
    const token = generateOpaqueToken(32);
    const tokenHash = hashToken(token);
    const expiresAt = new Date(Date.now() + ttlHours * 3_600_000);

    const result = await query<{
      id: string;
      expires_at: Date;
      revoked_at: Date | null;
      created_at: Date;
      last_accessed_at: Date | null;
      access_count: number;
    }>(
      `insert into handoff_links (case_id, token_hash, created_by, expires_at)
       values ($1, $2, $3, $4)
       returning id, expires_at, revoked_at, created_at, last_accessed_at, access_count`,
      [id, tokenHash, user.id, expiresAt.toISOString()],
    );
    const link = result.rows[0];

    // The raw token is returned once and never stored; only its SHA-256 hash lives in the DB.
    await writeAudit(null, user.id, id, "handoff_created", {
      link_id: link.id,
      expires_at: expiresAt.toISOString(),
      ttl_hours: ttlHours,
    });

    const origin = (process.env.NEXT_PUBLIC_APP_URL ?? new URL(request.url).origin).replace(/\/+$/, "");
    return jsonOk(
      {
        link: toView(link),
        token,
        url: `${origin}/handoff/${token}`,
        expires_at: expiresAt.toISOString(),
      },
      201,
    );
  } catch (error) {
    console.error("create handoff link failed", error instanceof Error ? error.message : error);
    return jsonError(500, "server_error", "Unable to create a handoff link right now.");
  }
}
