import { NextResponse } from "next/server";
import { verifyPurgeAuthorization } from "@/lib/purge-auth";
import { runRetentionPurge } from "@/lib/retention";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handlePurgeRequest(request: Request): Promise<NextResponse> {
  const authorization = verifyPurgeAuthorization(
    request.headers.get("authorization"),
    process.env.CRON_SECRET,
  );
  if (authorization === "not_configured") {
    return NextResponse.json({ error: "purge_not_configured" }, { status: 503 });
  }
  if (authorization !== "authorized") {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  try {
    const result = await runRetentionPurge();
    console.log(
      `[cardiobridge] Purged ${result.cases} expired case(s), ${result.sessions} session(s), ` +
        `${result.challenges} MFA challenge(s), ${result.rateLimits} rate-limit bucket(s).`,
    );
    return NextResponse.json({ ok: true, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error(
      `[cardiobridge] retention purge failed: ${
        error instanceof Error ? error.message : "unknown error"
      }`,
    );
    return NextResponse.json({ error: "purge_failed" }, { status: 500 });
  }
}

export async function GET(request: Request): Promise<NextResponse> {
  return handlePurgeRequest(request);
}

export async function POST(request: Request): Promise<NextResponse> {
  return handlePurgeRequest(request);
}
