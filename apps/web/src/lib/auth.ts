import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { query } from "./db";
import { hashToken } from "./privacy-server";
import { hashPassword, verifyPassword } from "./password";
import type { SessionUser } from "./types";

export const SESSION_COOKIE = "cb_session";

export { hashPassword, verifyPassword };

function shouldUseSecureCookie(): boolean {
  if (process.env.COOKIE_SECURE === "true") return true;
  if (process.env.COOKIE_SECURE === "false") return false;
  return (process.env.NEXT_PUBLIC_APP_URL ?? "").startsWith("https://");
}

export async function createSession(userId: string): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashToken(token);
  const ttlDays = Math.max(1, Number(process.env.SESSION_TTL_DAYS ?? 7));
  const expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000);
  await query(
    "insert into sessions (user_id, token_hash, expires_at) values ($1, $2, $3)",
    [userId, tokenHash, expiresAt.toISOString()],
  );
  return { token, expiresAt };
}

export async function setSessionCookie(token: string, expiresAt: Date): Promise<void> {
  const store = await cookies();
  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: shouldUseSecureCookie(),
    path: "/",
    expires: expiresAt,
  });
}

export async function clearSessionCookie(): Promise<void> {
  const store = await cookies();
  store.set(SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: shouldUseSecureCookie(),
    path: "/",
    maxAge: 0,
  });
}

export async function getSessionUser(): Promise<SessionUser | null> {
  let token: string | undefined;
  try {
    const store = await cookies();
    token = store.get(SESSION_COOKIE)?.value;
  } catch {
    return null;
  }
  if (!token) return null;
  try {
    const result = await query<{
      id: string;
      email: string;
      full_name: string;
      role: SessionUser["role"];
      facility_code: string;
      verified_at: Date | null;
      expires_at: Date;
    }>(
      `select u.id, u.email, u.full_name, u.role, u.facility_code, u.verified_at, s.expires_at
         from sessions s
         join users u on u.id = s.user_id
        where s.token_hash = $1
          and s.expires_at > now()
          and u.password_hash not like 'disabled$%'`,
      [hashToken(token)],
    );
    if (result.rows.length === 0) return null;
    const row = result.rows[0];
    return {
      id: row.id,
      email: row.email,
      full_name: row.full_name,
      role: row.role,
      facility_code: row.facility_code,
      verified_at: row.verified_at ? new Date(row.verified_at).toISOString() : null,
    };
  } catch (error) {
    console.error("getSessionUser failed", error instanceof Error ? error.message : error);
    return null;
  }
}

export async function getCurrentSessionTokenHash(): Promise<string | null> {
  try {
    const store = await cookies();
    const token = store.get(SESSION_COOKIE)?.value;
    return token ? hashToken(token) : null;
  } catch {
    return null;
  }
}

export async function revokeCurrentSession(): Promise<void> {
  try {
    const store = await cookies();
    const token = store.get(SESSION_COOKIE)?.value;
    if (token) {
      await query("delete from sessions where token_hash = $1", [hashToken(token)]);
    }
  } catch {
    // best effort
  }
}
