"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowLeft, ArrowRight, Eye, EyeOff, KeyRound, LockKeyhole, Mail } from "lucide-react";

interface ApiError {
  error?: { code?: string; message?: string };
}

export function LoginForm() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const payload = (await response.json().catch(() => null)) as
        | { user?: unknown; mfa_required?: boolean; challenge_token?: string; error?: { message?: string } }
        | null;
      if (!response.ok) {
        setError(payload?.error?.message ?? "Unable to sign in. Check your details and try again.");
        setSubmitting(false);
        return;
      }
      if (payload?.mfa_required && payload.challenge_token) {
        setChallengeToken(payload.challenge_token);
        setCode("");
        setPassword("");
        setError(null);
        setSubmitting(false);
        return;
      }
      router.replace("/");
      router.refresh();
    } catch {
      setError("Network error. Check your connection and try again.");
      setSubmitting(false);
    }
  }

  async function handleVerify(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || !challengeToken) return;
    setError(null);
    setSubmitting(true);
    try {
      const response = await fetch("/api/auth/mfa/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ challenge_token: challengeToken, code }),
      });
      const payload = (await response.json().catch(() => null)) as ({ user?: unknown } & ApiError) | null;
      if (!response.ok) {
        if (payload?.error?.code === "mfa_challenge_invalid" || payload?.error?.code === "invalid_request") {
          setChallengeToken(null);
          setCode("");
        }
        setError(payload?.error?.message ?? "Unable to verify that code. Please try again.");
        setSubmitting(false);
        return;
      }
      router.replace("/");
      router.refresh();
    } catch {
      setError("Network error. Check your connection and try again.");
      setSubmitting(false);
    }
  }

  function fillDemo() {
    setEmail("doctor@cardiobridge.local");
    setPassword("demo1234");
    setError(null);
  }

  function cancelMfa() {
    setChallengeToken(null);
    setCode("");
    setError(null);
  }

  return (
    <div className="cb-card p-6 sm:p-8">
      {challengeToken ? (
        <>
          <div className="mb-6">
            <div className="text-[11px] font-bold uppercase tracking-[0.09em] text-teal-700">Two-factor verification</div>
            <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-slate-900">Confirm it&apos;s you</h1>
            <p className="mt-1.5 text-sm text-slate-500">
              Enter the 6-digit code from your authenticator app, or use one of your recovery codes.
            </p>
          </div>

          <form onSubmit={handleVerify} className="space-y-4" noValidate>
            <div>
              <label htmlFor="mfa-code" className="mb-1.5 block text-[13px] font-semibold text-slate-700">
                Verification or recovery code
              </label>
              <div className="relative">
                <KeyRound
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  id="mfa-code"
                  name="code"
                  type="text"
                  inputMode="text"
                  autoComplete="one-time-code"
                  autoCapitalize="characters"
                  spellCheck={false}
                  required
                  autoFocus
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                  placeholder="123456 or XXXX-XXXX"
                  className="cb-focus w-full rounded-xl border border-slate-200 bg-white py-2.5 pl-10 pr-3.5 text-sm tracking-[0.08em] text-slate-900 placeholder:tracking-normal placeholder:text-slate-400 focus:border-teal-600"
                />
              </div>
              <p className="mt-1.5 text-[12px] text-slate-500">
                For {email || "your account"}. Codes rotate every 30 seconds and can only be used once.
              </p>
            </div>

            {error ? (
              <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-[13px] font-medium text-red-800">
                {error}
              </div>
            ) : null}

            <button
              type="submit"
              disabled={submitting}
              className="cb-focus flex w-full items-center justify-center gap-2 rounded-xl bg-teal-900 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-teal-950 disabled:opacity-60"
            >
              {submitting ? "Verifying…" : "Verify & sign in"}
              {!submitting ? <ArrowRight className="h-4 w-4" aria-hidden="true" /> : null}
            </button>

            <button
              type="button"
              onClick={cancelMfa}
              disabled={submitting}
              className="cb-focus flex w-full items-center justify-center gap-1.5 rounded-xl px-4 py-2 text-[13px] font-semibold text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Use a different account
            </button>
          </form>
        </>
      ) : (
        <>
          <div className="mb-6">
            <div className="text-[11px] font-bold uppercase tracking-[0.09em] text-teal-700">Clinician access</div>
            <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-slate-900">Sign in to your facility</h1>
            <p className="mt-1.5 text-sm text-slate-500">Use your verified CardioBridge clinician account.</p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            <div>
              <label htmlFor="email" className="mb-1.5 block text-[13px] font-semibold text-slate-700">
                Work email
              </label>
              <div className="relative">
                <Mail
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  id="email"
                  name="email"
                  type="email"
                  autoComplete="username"
                  required
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="name@facility.ng"
                  className="cb-focus w-full rounded-xl border border-slate-200 bg-white py-2.5 pl-10 pr-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-600"
                />
              </div>
            </div>

            <div>
              <label htmlFor="password" className="mb-1.5 block text-[13px] font-semibold text-slate-700">
                Password
              </label>
              <div className="relative">
                <LockKeyhole
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  id="password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Enter your password"
                  className="cb-focus w-full rounded-xl border border-slate-200 bg-white py-2.5 pl-10 pr-11 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-600"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  className="cb-focus absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
                </button>
              </div>
            </div>

            {error ? (
              <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-[13px] font-medium text-red-800">
                {error}
              </div>
            ) : null}

            <button
              type="submit"
              disabled={submitting}
              className="cb-focus flex w-full items-center justify-center gap-2 rounded-xl bg-teal-900 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-teal-950 disabled:opacity-60"
            >
              {submitting ? "Signing in…" : "Sign in"}
              {!submitting ? <ArrowRight className="h-4 w-4" aria-hidden="true" /> : null}
            </button>
          </form>

          <div className="mt-5 rounded-xl border border-dashed border-slate-300 bg-slate-50/80 px-3.5 py-3">
            <div className="flex items-center justify-between gap-3">
              <div className="text-[12px] leading-snug text-slate-600">
                <span className="font-semibold text-slate-800">Local demo clinician</span>
                <br />
                doctor@cardiobridge.local · demo1234
              </div>
              <button
                type="button"
                onClick={fillDemo}
                className="cb-focus shrink-0 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[12px] font-semibold text-slate-700 hover:bg-slate-100"
              >
                Fill
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
