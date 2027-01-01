"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  ShieldOff,
  Users,
} from "lucide-react";
import { formatUtc, roleLabel } from "@/lib/clinical";
import {
  CLINICIAN_ROLES,
  MIN_PASSWORD_LENGTH,
  type ClinicianRole,
  type ClinicianSummary,
} from "@/lib/clinician-rules";

const PASSWORD_ALPHABET =
  "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%*-_";

function generatePassword(length = 20): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => PASSWORD_ALPHABET[byte % PASSWORD_ALPHABET.length]).join("");
}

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

function PasswordInput({
  id,
  label,
  value,
  onChange,
  disabled = false,
  autoComplete = "new-password",
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  autoComplete?: string;
}) {
  const [visible, setVisible] = useState(false);
  const [copied, setCopied] = useState(false);

  async function copyValue() {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setVisible(true);
    }
  }

  return (
    <div>
      <label htmlFor={id} className="block text-[12px] font-semibold text-slate-700">
        {label}
      </label>
      <div className="mt-1.5 flex flex-wrap gap-2">
        <input
          id={id}
          type={visible ? "text" : "password"}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          required
          minLength={MIN_PASSWORD_LENGTH}
          maxLength={256}
          autoComplete={autoComplete}
          disabled={disabled}
          className="cb-focus min-w-[180px] flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-[13px] text-slate-800"
        />
        <button
          type="button"
          onClick={() => setVisible((current) => !current)}
          disabled={disabled}
          className="cb-focus rounded-xl border border-slate-200 bg-white px-3 py-2 text-[12px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-60"
        >
          {visible ? "Hide" : "Show"}
        </button>
        <button
          type="button"
          onClick={() => onChange(generatePassword())}
          disabled={disabled}
          className="cb-focus inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-[12px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-60"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Generate
        </button>
        <button
          type="button"
          onClick={() => void copyValue()}
          disabled={disabled || !value}
          className="cb-focus inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-[12px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-60"
        >
          {copied ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <p className="mt-1.5 text-[11px] text-slate-500">
        Minimum {MIN_PASSWORD_LENGTH} characters. Share the temporary password out of band; it is stored only as a
        scrypt hash and is never shown again.
      </p>
    </div>
  );
}

export function ClinicianAdminPanel({
  currentUserId,
  facilityCode,
}: {
  currentUserId: string;
  facilityCode: string;
}) {
  const [clinicians, setClinicians] = useState<ClinicianSummary[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<ClinicianRole>("junior_doctor");
  const [password, setPassword] = useState("");
  const [creating, setCreating] = useState(false);

  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [passwordTarget, setPasswordTarget] = useState<ClinicianSummary | null>(null);
  const [resetPassword, setResetPassword] = useState("");
  const [resettingPassword, setResettingPassword] = useState(false);

  const loadClinicians = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/admin/clinicians", { cache: "no-store" });
      const payload = (await response.json().catch(() => null)) as
        | ({ clinicians?: ClinicianSummary[] } & ApiErrorShape)
        | null;
      if (!response.ok || !payload?.clinicians) {
        setError(errorMessage(payload, "Unable to load clinician accounts right now."));
        return;
      }
      setClinicians(payload.clinicians);
      setError(null);
    } catch {
      setError("Network error. Unable to load clinician accounts.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadClinicians();
  }, [loadClinicians]);

  function clearMessages() {
    setError(null);
    setNotice(null);
  }

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (creating) return;
    clearMessages();
    setCreating(true);
    try {
      const response = await fetch("/api/admin/clinicians", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ full_name: fullName, email, role, password }),
      });
      const payload = (await response.json().catch(() => null)) as
        | ({ clinician?: ClinicianSummary } & ApiErrorShape)
        | null;
      if (!response.ok || !payload?.clinician) {
        setError(errorMessage(payload, "Unable to create the clinician account."));
        return;
      }
      setNotice(`Created ${payload.clinician.email}. Share the temporary password securely.`);
      setFullName("");
      setEmail("");
      setRole("junior_doctor");
      setPassword("");
      await loadClinicians();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setCreating(false);
    }
  }

  async function runAction(target: ClinicianSummary, action: "disable" | "reset_mfa") {
    if (actionBusy) return;
    const prompt =
      action === "disable"
        ? `Disable ${target.full_name} (${target.email})? Active sessions are revoked and sign-in is blocked.`
        : `Reset MFA for ${target.full_name} (${target.email})? Their authenticator and recovery codes are removed and sessions are revoked.`;
    if (typeof window !== "undefined" && !window.confirm(prompt)) return;

    clearMessages();
    setActionBusy(`${target.id}:${action}`);
    try {
      const response = await fetch(`/api/admin/clinicians/${target.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const payload = (await response.json().catch(() => null)) as ApiErrorShape | null;
      if (!response.ok) {
        setError(errorMessage(payload, "Unable to update the clinician account."));
        return;
      }
      if (action === "disable") {
        setNotice(`Disabled ${target.email} and revoked their sessions.`);
        if (passwordTarget?.id === target.id) {
          setPasswordTarget(null);
          setResetPassword("");
        }
      } else {
        setNotice(`Reset MFA for ${target.email}. They will need to enroll again after signing in.`);
      }
      await loadClinicians();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setActionBusy(null);
    }
  }

  async function handleResetPassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!passwordTarget || resettingPassword) return;
    clearMessages();
    if (resetPassword.length < MIN_PASSWORD_LENGTH) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    setResettingPassword(true);
    try {
      const response = await fetch(`/api/admin/clinicians/${passwordTarget.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set_password", password: resetPassword }),
      });
      const payload = (await response.json().catch(() => null)) as ApiErrorShape | null;
      if (!response.ok) {
        setError(errorMessage(payload, "Unable to update the password."));
        return;
      }
      const wasDisabled = passwordTarget.disabled;
      setNotice(
        `Updated the password for ${passwordTarget.email} and revoked their sessions${
          wasDisabled ? "; the account is active again." : "."
        }`,
      );
      setPasswordTarget(null);
      setResetPassword("");
      await loadClinicians();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setResettingPassword(false);
    }
  }

  const activeCount = clinicians?.filter((person) => !person.disabled).length ?? 0;
  const disabledCount = clinicians?.filter((person) => person.disabled).length ?? 0;

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.09em] text-teal-700">
            {facilityCode} · Facility administration
          </p>
          <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-slate-900 sm:text-[28px]">
            Clinician accounts
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-500">
            Create accounts for clinicians at your facility, reset forgotten passwords or authenticators, and disable
            accounts that should no longer have access. Every action is written to the immutable audit trail.
          </p>
        </div>
        <div className="inline-flex shrink-0 items-center gap-2 self-start rounded-xl border border-teal-100 bg-teal-50 px-3 py-2 text-[12px] font-semibold text-teal-900 sm:self-auto">
          <Users className="h-4 w-4" aria-hidden="true" />
          {activeCount} active · {disabledCount} disabled
        </div>
      </header>

      {error ? (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-[12.5px] font-medium text-red-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {error}
        </div>
      ) : null}
      {notice ? (
        <div role="status" className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-[12.5px] font-medium text-emerald-800">
          <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {notice}
        </div>
      ) : null}

      <section className="cb-card p-5" aria-labelledby="create-clinician-heading">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal-900 text-teal-200">
            <Plus className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <h2 id="create-clinician-heading" className="text-[15px] font-bold tracking-tight text-slate-900">
              Add clinician
            </h2>
            <p className="mt-1 text-[12.5px] leading-relaxed text-slate-500">
              New accounts are added to facility <span className="font-semibold text-slate-700">{facilityCode}</span>.
              They can enable TOTP two-factor authentication from Security after their first sign-in.
            </p>
          </div>
        </div>
        <form onSubmit={(event) => void handleCreate(event)} className="mt-4 grid gap-4 lg:grid-cols-2">
          <div>
            <label htmlFor="clinician-name" className="block text-[12px] font-semibold text-slate-700">
              Full name
            </label>
            <input
              id="clinician-name"
              type="text"
              value={fullName}
              onChange={(event) => setFullName(event.target.value)}
              required
              minLength={2}
              maxLength={120}
              autoComplete="off"
              placeholder="Dr. Amaka Eze"
              disabled={creating}
              className="cb-focus mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-[13px] text-slate-800"
            />
          </div>
          <div>
            <label htmlFor="clinician-email" className="block text-[12px] font-semibold text-slate-700">
              Email
            </label>
            <input
              id="clinician-email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
              maxLength={320}
              autoComplete="off"
              placeholder="doctor@clinic.org"
              disabled={creating}
              className="cb-focus mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-[13px] text-slate-800"
            />
          </div>
          <div>
            <label htmlFor="clinician-role" className="block text-[12px] font-semibold text-slate-700">
              Role
            </label>
            <select
              id="clinician-role"
              value={role}
              onChange={(event) => setRole(event.target.value as ClinicianRole)}
              disabled={creating}
              className="cb-focus mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-[13px] font-medium text-slate-700"
            >
              {CLINICIAN_ROLES.map((option) => (
                <option key={option} value={option}>
                  {roleLabel(option)}
                </option>
              ))}
            </select>
          </div>
          <PasswordInput
            id="clinician-password"
            label="Temporary password"
            value={password}
            onChange={setPassword}
            disabled={creating}
          />
          <div className="lg:col-span-2">
            <button
              type="submit"
              disabled={creating}
              className="cb-focus inline-flex items-center gap-2 rounded-xl bg-teal-900 px-4 py-2.5 text-[13px] font-semibold text-white hover:bg-teal-950 disabled:opacity-60"
            >
              {creating ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />}
              {creating ? "Creating account…" : "Create clinician account"}
            </button>
          </div>
        </form>
      </section>

      <section className="cb-card overflow-hidden" aria-labelledby="clinician-list-heading">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div>
            <h2 id="clinician-list-heading" className="text-[15px] font-bold tracking-tight text-slate-900">
              Facility clinicians
            </h2>
            <p className="mt-0.5 text-[12px] text-slate-500">
              Accounts are scoped to {facilityCode}. You cannot change your own account from this page.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadClinicians()}
            disabled={loading}
            className="cb-focus inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
            Refresh
          </button>
        </div>

        {loading && !clinicians ? (
          <div className="flex items-center gap-2 px-5 py-8 text-[12.5px] text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            Loading clinicians…
          </div>
        ) : !clinicians || clinicians.length === 0 ? (
          <p className="px-5 py-8 text-[12.5px] text-slate-500">No clinician accounts found at this facility.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {clinicians.map((person) => {
              const isSelf = person.id === currentUserId;
              const busyPrefix = `${person.id}:`;
              const busy = actionBusy?.startsWith(busyPrefix) ?? false;
              return (
                <li key={person.id} className="px-5 py-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[14px] font-bold text-slate-900">{person.full_name}</span>
                        {isSelf ? (
                          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.04em] text-slate-600 ring-1 ring-inset ring-slate-200">
                            You
                          </span>
                        ) : null}
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.04em] ring-1 ring-inset ${
                            person.disabled
                              ? "bg-red-50 text-red-800 ring-red-200"
                              : "bg-emerald-50 text-emerald-800 ring-emerald-200"
                          }`}
                        >
                          {person.disabled ? "Disabled" : "Active"}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.04em] ring-1 ring-inset ${
                            person.mfa_enabled
                              ? "bg-teal-50 text-teal-800 ring-teal-200"
                              : "bg-slate-100 text-slate-600 ring-slate-200"
                          }`}
                        >
                          MFA {person.mfa_enabled ? "on" : "off"}
                        </span>
                      </div>
                      <div className="mt-1 break-all text-[12.5px] text-slate-600">{person.email}</div>
                      <div className="mt-1 text-[11.5px] text-slate-400">
                        {roleLabel(person.role)} · {person.active_sessions} active session
                        {person.active_sessions === 1 ? "" : "s"} · added {formatUtc(person.created_at)}
                      </div>
                    </div>

                    {isSelf ? (
                      <p className="max-w-[220px] text-[11.5px] leading-relaxed text-slate-500">
                        Manage your own password and MFA from{" "}
                        <a href="/security" className="cb-focus font-semibold text-teal-800 underline">
                          Security
                        </a>
                        .
                      </p>
                    ) : (
                      <div className="flex shrink-0 flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            clearMessages();
                            setPasswordTarget((current) => (current?.id === person.id ? null : person));
                            setResetPassword("");
                          }}
                          disabled={busy || resettingPassword}
                          className="cb-focus inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                        >
                          <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                          {person.disabled ? "Set password" : "Reset password"}
                        </button>
                        <button
                          type="button"
                          onClick={() => void runAction(person, "reset_mfa")}
                          disabled={busy || resettingPassword}
                          className="cb-focus inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                        >
                          {actionBusy === `${person.id}:reset_mfa` ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          Reset MFA
                        </button>
                        {!person.disabled ? (
                          <button
                            type="button"
                            onClick={() => void runAction(person, "disable")}
                            disabled={busy || resettingPassword}
                            className="cb-focus inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-[12px] font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60"
                          >
                            {actionBusy === `${person.id}:disable` ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <ShieldOff className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            Disable
                          </button>
                        ) : null}
                      </div>
                    )}
                  </div>

                  {passwordTarget?.id === person.id ? (
                    <form
                      onSubmit={(event) => void handleResetPassword(event)}
                      className="mt-3 rounded-xl border border-teal-200 bg-teal-50/60 p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-[13px] font-bold text-teal-950">
                          Set temporary password for {person.full_name}
                        </h3>
                        <button
                          type="button"
                          onClick={() => {
                            setPasswordTarget(null);
                            setResetPassword("");
                          }}
                          disabled={resettingPassword}
                          className="cb-focus text-[12px] font-semibold text-teal-800 underline disabled:opacity-60"
                        >
                          Cancel
                        </button>
                      </div>
                      <p className="mt-1 text-[11.5px] leading-relaxed text-teal-900/80">
                        {person.disabled
                          ? "This account is disabled. Setting a new password re-enables sign-in."
                          : "This immediately revokes the clinician's active sessions and pending MFA challenges."}
                      </p>
                      <div className="mt-3">
                        <PasswordInput
                          id={`reset-password-${person.id}`}
                          label="New temporary password"
                          value={resetPassword}
                          onChange={setResetPassword}
                          disabled={resettingPassword}
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={resettingPassword}
                        className="cb-focus mt-3 inline-flex items-center gap-2 rounded-xl bg-teal-900 px-3.5 py-2 text-[12.5px] font-semibold text-white hover:bg-teal-950 disabled:opacity-60"
                      >
                        {resettingPassword ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                        {resettingPassword ? "Updating…" : "Update password"}
                      </button>
                    </form>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
