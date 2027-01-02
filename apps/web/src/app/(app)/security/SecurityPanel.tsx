"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  KeyRound,
  LockKeyhole,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
} from "lucide-react";
import { MIN_PASSWORD_LENGTH } from "@/lib/clinician-rules";

interface MfaStatus {
  enabled: boolean;
  pending: boolean;
  backupCodesRemaining: number;
  confirmedAt: string | null;
}

interface SetupPayload {
  secret: string;
  otpauth_uri: string;
  issuer: string;
  account: string;
  digits: number;
  period_seconds: number;
}

interface UserSession {
  id: string;
  created_at: string;
  expires_at: string;
  current: boolean;
}

interface ApiErrorShape {
  error?: { code?: string; message?: string };
}

function formatSecret(secret: string): string {
  return secret.toUpperCase().replace(/\s+/g, "").match(/.{1,4}/g)?.join(" ") ?? secret;
}

function errorMessage(payload: unknown, fallback: string): string {
  if (payload && typeof payload === "object") {
    const err = (payload as ApiErrorShape).error;
    if (err && typeof err.message === "string") return err.message;
  }
  return fallback;
}

function formatDate(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

async function postJson<T>(url: string, body: Record<string, unknown>): Promise<{ ok: boolean; payload: T | null }> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = (await response.json().catch(() => null)) as T | null;
  return { ok: response.ok, payload };
}

export function SecurityPanel() {
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [enrollment, setEnrollment] = useState<SetupPayload | null>(null);
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [codesOrigin, setCodesOrigin] = useState<"enabled" | "regenerated" | null>(null);
  const [enabledAction, setEnabledAction] = useState<"none" | "regenerate" | "disable">("none");
  const [copied, setCopied] = useState<string | null>(null);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordNotice, setPasswordNotice] = useState<string | null>(null);
  const [sessions, setSessions] = useState<UserSession[] | null>(null);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [sessionsNotice, setSessionsNotice] = useState<string | null>(null);
  const [sessionBusy, setSessionBusy] = useState<string | null>(null);

  const loadSessions = useCallback(async () => {
    try {
      const response = await fetch("/api/auth/sessions", { cache: "no-store" });
      const payload = (await response.json().catch(() => null)) as
        | ({ sessions?: UserSession[] } & ApiErrorShape)
        | null;
      if (!response.ok || !payload || !Array.isArray(payload.sessions)) {
        setSessionsError(errorMessage(payload, "Unable to load active sessions right now."));
        return;
      }
      setSessions(payload.sessions);
      setSessionsError(null);
    } catch {
      setSessionsError("Network error. Unable to load active sessions.");
    }
  }, []);

  const loadStatus = useCallback(async () => {
    try {
      const response = await fetch("/api/auth/mfa", { cache: "no-store" });
      const payload = (await response.json().catch(() => null)) as (MfaStatus & ApiErrorShape) | null;
      if (!response.ok || !payload) {
        setLoadError(errorMessage(payload, "Unable to load security settings right now."));
        return;
      }
      setStatus({
        enabled: Boolean(payload.enabled),
        pending: Boolean(payload.pending),
        backupCodesRemaining: Number(payload.backupCodesRemaining ?? 0),
        confirmedAt: payload.confirmedAt ?? null,
      });
      setLoadError(null);
    } catch {
      setLoadError("Network error. Unable to load security settings.");
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    void loadSessions();
  }, [loadStatus, loadSessions]);

  async function copyText(value: string, key: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
      window.setTimeout(() => setCopied((current) => (current === key ? null : current)), 2000);
    } catch {
      setError("Clipboard access is blocked in this browser. Select and copy the text manually.");
    }
  }

  function resetMessages() {
    setError(null);
    setNotice(null);
  }

  async function changePassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (passwordBusy) return;
    setPasswordError(null);
    setPasswordNotice(null);
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setPasswordError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("New password and confirmation do not match.");
      return;
    }
    setPasswordBusy(true);
    try {
      const { ok, payload } = await postJson<
        { changed: boolean; sessions_revoked: number } & ApiErrorShape
      >("/api/auth/password", {
        current_password: currentPassword,
        new_password: newPassword,
      });
      if (!ok || !payload?.changed) {
        setPasswordError(errorMessage(payload, "Unable to update your password."));
        return;
      }
      const revoked = Number(payload.sessions_revoked ?? 0);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordNotice(
        revoked > 0
          ? `Password updated. ${revoked} other session${revoked === 1 ? "" : "s"} signed out.`
          : "Password updated.",
      );
      if (revoked > 0) await loadSessions();
    } catch {
      setPasswordError("Network error. Please try again.");
    } finally {
      setPasswordBusy(false);
    }
  }

  async function signOutOtherSessions() {
    if (sessionBusy) return;
    setSessionsError(null);
    setSessionsNotice(null);
    setSessionBusy("others");
    try {
      const response = await fetch("/api/auth/sessions/revoke-others", { method: "POST" });
      const payload = (await response.json().catch(() => null)) as ({ revoked?: number } & ApiErrorShape) | null;
      if (!response.ok || !payload) {
        setSessionsError(errorMessage(payload, "Unable to sign out other sessions."));
        return;
      }
      const revoked = Number(payload.revoked ?? 0);
      setSessionsNotice(
        revoked > 0
          ? `Signed out ${revoked} other session${revoked === 1 ? "" : "s"}.`
          : "No other active sessions to sign out.",
      );
      await loadSessions();
    } catch {
      setSessionsError("Network error. Please try again.");
    } finally {
      setSessionBusy(null);
    }
  }

  async function signOutSession(sessionId: string) {
    if (sessionBusy) return;
    setSessionsError(null);
    setSessionsNotice(null);
    setSessionBusy(sessionId);
    try {
      const response = await fetch(`/api/auth/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE" });
      const payload = (await response.json().catch(() => null)) as ({ revoked?: boolean } & ApiErrorShape) | null;
      if (!response.ok || !payload) {
        setSessionsError(errorMessage(payload, "Unable to sign out that session."));
        await loadSessions();
        return;
      }
      setSessionsNotice("Session signed out.");
      await loadSessions();
    } catch {
      setSessionsError("Network error. Please try again.");
    } finally {
      setSessionBusy(null);
    }
  }

  async function startSetup(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    resetMessages();
    setBusy(true);
    try {
      const { ok, payload } = await postJson<SetupPayload & ApiErrorShape>("/api/auth/mfa/setup", { password });
      if (!ok || !payload || !payload.secret) {
        if (payload?.error?.code === "mfa_already_enabled") await loadStatus();
        setError(errorMessage(payload, "Unable to start two-factor setup."));
        return;
      }
      setEnrollment(payload);
      setPassword("");
      setCode("");
      setBackupCodes(null);
      setCodesOrigin(null);
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function confirmSetup(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    resetMessages();
    setBusy(true);
    try {
      const { ok, payload } = await postJson<
        { enabled: boolean; backup_codes: string[]; backup_codes_remaining: number } & ApiErrorShape
      >("/api/auth/mfa/enable", { code });
      if (!ok || !payload) {
        setError(errorMessage(payload, "Unable to enable two-factor authentication."));
        return;
      }
      setEnrollment(null);
      setCode("");
      setBackupCodes(payload.backup_codes ?? []);
      setCodesOrigin("enabled");
      setNotice("Two-factor authentication is now enabled for your account.");
      await loadStatus();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function regenerateCodes(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    resetMessages();
    setBusy(true);
    try {
      const { ok, payload } = await postJson<{ backup_codes: string[] } & ApiErrorShape>(
        "/api/auth/mfa/backup-codes",
        { password, code },
      );
      if (!ok || !payload) {
        setError(errorMessage(payload, "Unable to regenerate recovery codes."));
        return;
      }
      setBackupCodes(payload.backup_codes ?? []);
      setCodesOrigin("regenerated");
      setPassword("");
      setCode("");
      setEnabledAction("none");
      setNotice("Previous recovery codes are now invalid. Save the new codes securely.");
      await loadStatus();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function disableMfa(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    resetMessages();
    setBusy(true);
    try {
      const { ok, payload } = await postJson<{ enabled: boolean } & ApiErrorShape>("/api/auth/mfa/disable", {
        password,
        code,
      });
      if (!ok || !payload) {
        setError(errorMessage(payload, "Unable to disable two-factor authentication."));
        return;
      }
      setPassword("");
      setCode("");
      setEnabledAction("none");
      setEnrollment(null);
      setBackupCodes(null);
      setCodesOrigin(null);
      setNotice("Two-factor authentication has been disabled for your account.");
      await loadStatus();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  function restartSetup() {
    resetMessages();
    setEnrollment(null);
    setPassword("");
    setCode("");
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header className="space-y-2">
        <div className="text-[11px] font-bold uppercase tracking-[0.09em] text-teal-700">Account security</div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Security</h1>
        <p className="max-w-2xl text-sm leading-relaxed text-slate-600">
          Manage your password, review and revoke active sessions, and add a time-based one-time code from an
          authenticator app on top of it. Recovery codes let you sign in if you lose access to the app. Security changes
          are recorded in the immutable audit trail.
        </p>
      </header>

      {loadError ? (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-[13px] font-medium text-red-800">
          {loadError}
        </div>
      ) : null}

      {notice ? (
        <div role="status" className="rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-[13px] font-medium text-teal-900">
          {notice}
        </div>
      ) : null}

      {error ? (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-[13px] font-medium text-red-800">
          {error}
        </div>
      ) : null}

      {backupCodes && backupCodes.length > 0 ? (
        <section className="cb-card border-amber-200 bg-amber-50/60 p-5 sm:p-6" aria-labelledby="recovery-codes-heading">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <h2 id="recovery-codes-heading" className="text-base font-bold text-amber-950">
                Save your recovery codes now
              </h2>
              <p className="mt-1 text-[13px] leading-relaxed text-amber-900/80">
                These codes are shown only once. Each code can be used once to sign in if you lose your authenticator
                app.{" "}
                {codesOrigin === "regenerated"
                  ? "Any codes issued earlier no longer work."
                  : "Store them somewhere safe and offline."}
              </p>
              <ul className="mt-4 grid grid-cols-2 gap-2 font-mono text-[13px] font-semibold tracking-wider text-amber-950 sm:grid-cols-5">
                {backupCodes.map((backupCode) => (
                  <li key={backupCode} className="rounded-lg border border-amber-200 bg-white px-2.5 py-2 text-center">
                    {backupCode}
                  </li>
                ))}
              </ul>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => copyText(backupCodes.join("\n"), "all-codes")}
                  className="cb-focus inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-[12px] font-semibold text-amber-900 hover:bg-amber-100"
                >
                  {copied === "all-codes" ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                  {copied === "all-codes" ? "Copied" : "Copy all codes"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBackupCodes(null);
                    setCodesOrigin(null);
                  }}
                  className="cb-focus rounded-lg bg-amber-900 px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-amber-950"
                >
                  I&apos;ve saved these codes
                </button>
              </div>
            </div>
          </div>
        </section>
      ) : null}

      <section className="cb-card p-5 sm:p-6" aria-labelledby="password-heading">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-500">
            <LockKeyhole className="h-[18px] w-[18px]" aria-hidden="true" />
          </div>
          <div>
            <h2 id="password-heading" className="text-base font-bold text-slate-900">
              Password
            </h2>
            <p className="text-[12.5px] text-slate-500">Change the password you use to sign in.</p>
          </div>
        </div>

        {passwordNotice ? (
          <div
            role="status"
            className="mt-4 rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-[13px] font-medium text-teal-900"
          >
            {passwordNotice}
          </div>
        ) : null}

        {passwordError ? (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-[13px] font-medium text-red-800"
          >
            {passwordError}
          </div>
        ) : null}

        <form onSubmit={changePassword} className="mt-5 space-y-4">
          <div>
            <label htmlFor="password-current" className="mb-1.5 block text-[13px] font-semibold text-slate-700">
              Current password
            </label>
            <input
              id="password-current"
              name="current_password"
              type="password"
              autoComplete="current-password"
              required
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
              className="cb-focus w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-teal-600"
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="password-new" className="mb-1.5 block text-[13px] font-semibold text-slate-700">
                New password
              </label>
              <input
                id="password-new"
                name="new_password"
                type="password"
                autoComplete="new-password"
                required
                minLength={MIN_PASSWORD_LENGTH}
                maxLength={256}
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                className="cb-focus w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-teal-600"
              />
            </div>
            <div>
              <label htmlFor="password-confirm" className="mb-1.5 block text-[13px] font-semibold text-slate-700">
                Confirm new password
              </label>
              <input
                id="password-confirm"
                name="confirm_password"
                type="password"
                autoComplete="new-password"
                required
                minLength={MIN_PASSWORD_LENGTH}
                maxLength={256}
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                className="cb-focus w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-teal-600"
              />
            </div>
          </div>
          <p className="text-[12px] leading-relaxed text-slate-500">
            Use at least {MIN_PASSWORD_LENGTH} characters. Changing your password signs out all other active sessions;
            this session stays signed in.
          </p>
          <button
            type="submit"
            disabled={
              passwordBusy ||
              currentPassword.length === 0 ||
              newPassword.length === 0 ||
              confirmPassword.length === 0
            }
            className="cb-focus inline-flex items-center gap-2 rounded-xl bg-teal-900 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-teal-950 disabled:opacity-50"
          >
            {passwordBusy ? "Updating…" : "Update password"}
            <KeyRound className="h-4 w-4" aria-hidden="true" />
          </button>
        </form>
      </section>

      <section className="cb-card p-5 sm:p-6" aria-labelledby="sessions-heading">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-500">
              <ShieldCheck className="h-[18px] w-[18px]" aria-hidden="true" />
            </div>
            <div>
              <h2 id="sessions-heading" className="text-base font-bold text-slate-900">
                Active sessions
              </h2>
              <p className="text-[12.5px] text-slate-500">
                {sessions
                  ? `${sessions.length} active session${sessions.length === 1 ? "" : "s"}`
                  : "Devices currently signed in to your account."}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setSessionsError(null);
              void loadSessions();
            }}
            disabled={sessionBusy !== null}
            className="cb-focus inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[12px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </button>
        </div>

        <p className="mt-4 text-[13px] leading-relaxed text-slate-600">
          Review where your account is signed in. Signing out a session revokes it immediately and the change is
          recorded in the audit trail.
        </p>

        {sessionsNotice ? (
          <div
            role="status"
            className="mt-4 rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-[13px] font-medium text-teal-900"
          >
            {sessionsNotice}
          </div>
        ) : null}

        {sessionsError ? (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-[13px] font-medium text-red-800"
          >
            {sessionsError}
          </div>
        ) : null}

        {sessions === null && !sessionsError ? (
          <div className="mt-4 text-[13px] text-slate-500">Loading active sessions…</div>
        ) : null}

        {sessions && sessions.length > 0 ? (
          <>
            <ul className="mt-4 space-y-2.5">
              {sessions.map((session) => (
                <li
                  key={session.id}
                  data-testid="session-row"
                  data-current={session.current ? "true" : "false"}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-semibold text-slate-800">
                        {session.current ? "This device" : "Signed-in session"}
                      </span>
                      {session.current ? (
                        <span className="rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-teal-800">
                          Current
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 text-[12px] text-slate-500">
                      Signed in {formatDate(session.created_at)} · Expires {formatDate(session.expires_at)}
                    </p>
                  </div>
                  {!session.current ? (
                    <button
                      type="button"
                      onClick={() => void signOutSession(session.id)}
                      disabled={sessionBusy !== null}
                      className="cb-focus rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[12px] font-semibold text-slate-700 hover:border-slate-400 hover:bg-slate-100 disabled:opacity-50"
                    >
                      {sessionBusy === session.id ? "Signing out…" : "Sign out"}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void signOutOtherSessions()}
                disabled={sessionBusy !== null || sessions.filter((session) => !session.current).length === 0}
                className="cb-focus inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-[13px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              >
                {sessionBusy === "others" ? "Signing out…" : "Sign out other sessions"}
              </button>
            </div>
          </>
        ) : null}
      </section>

      {!status && !loadError ? (
        <section className="cb-card p-6 text-sm text-slate-500">Loading security settings…</section>
      ) : null}

      {status && !status.enabled ? (
        <section className="cb-card p-5 sm:p-6" aria-labelledby="setup-heading">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-500">
                <ShieldOff className="h-[18px] w-[18px]" aria-hidden="true" />
              </div>
              <div>
                <h2 id="setup-heading" className="text-base font-bold text-slate-900">
                  Two-factor authentication
                </h2>
                <p className="text-[12.5px] text-slate-500">
                  {status.pending ? "Setup started — confirm a code to finish." : "Not enabled on this account."}
                </p>
              </div>
            </div>
            <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-600">
              Off
            </span>
          </div>

          {!enrollment ? (
            <form onSubmit={startSetup} className="mt-5 space-y-4">
              <p className="text-[13px] leading-relaxed text-slate-600">
                {status.pending
                  ? "Your previous setup was not confirmed. Restart setup to generate a fresh secret, then enter a code from your authenticator app."
                  : "Confirm your password to generate a new authenticator secret."}
              </p>
              <div>
                <label htmlFor="mfa-setup-password" className="mb-1.5 block text-[13px] font-semibold text-slate-700">
                  Current password
                </label>
                <div className="relative">
                  <LockKeyhole
                    className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                    aria-hidden="true"
                  />
                  <input
                    id="mfa-setup-password"
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    className="cb-focus w-full rounded-xl border border-slate-200 bg-white py-2.5 pl-10 pr-3.5 text-sm text-slate-900 focus:border-teal-600"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={busy || password.length === 0}
                className="cb-focus inline-flex items-center gap-2 rounded-xl bg-teal-900 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-teal-950 disabled:opacity-50"
              >
                {status.pending ? "Restart setup" : "Start setup"}
                <KeyRound className="h-4 w-4" aria-hidden="true" />
              </button>
            </form>
          ) : (
            <div className="mt-5 space-y-5">
              <ol className="space-y-2 text-[13px] leading-relaxed text-slate-600">
                <li>
                  <span className="font-semibold text-slate-800">1.</span> Add a manual entry in your authenticator app
                  (Google Authenticator, Authy, 1Password, or similar).
                </li>
                <li>
                  <span className="font-semibold text-slate-800">2.</span> Account:{" "}
                  <span className="font-semibold text-slate-800">{enrollment.account}</span> · Issuer:{" "}
                  <span className="font-semibold text-slate-800">{enrollment.issuer}</span> · Type: time-based ·{" "}
                  {enrollment.digits} digits / {enrollment.period_seconds}s.
                </li>
                <li>
                  <span className="font-semibold text-slate-800">3.</span> Enter the current code below to confirm and
                  receive recovery codes.
                </li>
              </ol>

              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-500">Setup key</div>
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <code
                    data-testid="mfa-secret"
                    className="break-all rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-[14px] font-semibold tracking-wider text-slate-900"
                  >
                    {formatSecret(enrollment.secret)}
                  </code>
                  <button
                    type="button"
                    onClick={() => copyText(enrollment.secret, "secret")}
                    className="cb-focus inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-[12px] font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    {copied === "secret" ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                    {copied === "secret" ? "Copied" : "Copy key"}
                  </button>
                </div>
                <details className="mt-3 text-[12px] text-slate-500">
                  <summary className="cb-focus cursor-pointer font-semibold text-slate-600">Advanced: otpauth URI</summary>
                  <code className="mt-2 block break-all rounded-lg border border-slate-200 bg-white p-2 font-mono text-[11px] text-slate-700">
                    {enrollment.otpauth_uri}
                  </code>
                </details>
              </div>

              <form onSubmit={confirmSetup} className="space-y-4">
                <div>
                  <label htmlFor="mfa-enable-code" className="mb-1.5 block text-[13px] font-semibold text-slate-700">
                    Authenticator code
                  </label>
                  <div className="relative">
                    <KeyRound
                      className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                      aria-hidden="true"
                    />
                    <input
                      id="mfa-enable-code"
                      name="code"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={8}
                      required
                      value={code}
                      onChange={(event) => setCode(event.target.value)}
                      placeholder="123456"
                      className="cb-focus w-full max-w-xs rounded-xl border border-slate-200 bg-white py-2.5 pl-10 pr-3.5 text-sm tracking-[0.12em] text-slate-900 placeholder:text-slate-400 focus:border-teal-600"
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="submit"
                    disabled={busy || code.trim().length < 6}
                    className="cb-focus inline-flex items-center gap-2 rounded-xl bg-teal-900 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-teal-950 disabled:opacity-50"
                  >
                    {busy ? "Verifying…" : "Verify & enable"}
                  </button>
                  <button
                    type="button"
                    onClick={restartSetup}
                    disabled={busy}
                    className="cb-focus rounded-xl px-3 py-2 text-[13px] font-semibold text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            </div>
          )}
        </section>
      ) : null}

      {status && status.enabled ? (
        <section className="cb-card p-5 sm:p-6" aria-labelledby="enabled-heading">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-teal-50 text-teal-700">
                <ShieldCheck className="h-[18px] w-[18px]" aria-hidden="true" />
              </div>
              <div>
                <h2 id="enabled-heading" className="text-base font-bold text-slate-900">
                  Two-factor authentication
                </h2>
                <p className="text-[12.5px] text-slate-500">
                  Enabled {formatDate(status.confirmedAt)} · {status.backupCodesRemaining} recovery code
                  {status.backupCodesRemaining === 1 ? "" : "s"} remaining
                </p>
              </div>
            </div>
            <span className="rounded-full border border-teal-200 bg-teal-50 px-2.5 py-1 text-[11px] font-semibold text-teal-800">
              On
            </span>
          </div>

          <p className="mt-4 text-[13px] leading-relaxed text-slate-600">
            Sign-in requires your password and a current authenticator code (or an unused recovery code). If you replace
            your authenticator app, regenerate recovery codes or disable and re-enroll.
          </p>

          {enabledAction === "none" ? (
            <div className="mt-5 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  resetMessages();
                  setEnabledAction("regenerate");
                }}
                className="cb-focus inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-[13px] font-semibold text-slate-700 hover:bg-slate-100"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Regenerate recovery codes
              </button>
              <button
                type="button"
                onClick={() => {
                  resetMessages();
                  setEnabledAction("disable");
                }}
                className="cb-focus inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-white px-3.5 py-2 text-[13px] font-semibold text-red-700 hover:bg-red-50"
              >
                <ShieldOff className="h-3.5 w-3.5" aria-hidden="true" />
                Disable two-factor
              </button>
            </div>
          ) : (
            <form
              onSubmit={enabledAction === "regenerate" ? regenerateCodes : disableMfa}
              className="mt-5 space-y-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4"
            >
              <div className="text-[13px] font-semibold text-slate-800">
                {enabledAction === "regenerate"
                  ? "Confirm your password and a current code to replace all recovery codes."
                  : "Confirm your password and a current code to turn off two-factor authentication."}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="mfa-action-password" className="mb-1.5 block text-[12.5px] font-semibold text-slate-700">
                    Current password
                  </label>
                  <input
                    id="mfa-action-password"
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    className="cb-focus w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-teal-600"
                  />
                </div>
                <div>
                  <label htmlFor="mfa-action-code" className="mb-1.5 block text-[12.5px] font-semibold text-slate-700">
                    Authenticator or recovery code
                  </label>
                  <input
                    id="mfa-action-code"
                    name="code"
                    type="text"
                    autoComplete="one-time-code"
                    required
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                    placeholder="123456 or XXXX-XXXX"
                    className="cb-focus w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-600"
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={busy || password.length === 0 || code.trim().length === 0}
                  className={`cb-focus inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition disabled:opacity-50 ${
                    enabledAction === "disable" ? "bg-red-700 hover:bg-red-800" : "bg-teal-900 hover:bg-teal-950"
                  }`}
                >
                  {busy
                    ? "Working…"
                    : enabledAction === "regenerate"
                      ? "Regenerate codes"
                      : "Disable two-factor"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEnabledAction("none");
                    setPassword("");
                    setCode("");
                    resetMessages();
                  }}
                  disabled={busy}
                  className="cb-focus rounded-xl px-3 py-2 text-[13px] font-semibold text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
        </section>
      ) : null}
    </div>
  );
}
