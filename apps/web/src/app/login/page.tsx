import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { LoginForm } from "./LoginForm";
import { BrandMark } from "@/components/BrandMark";

export const metadata = { title: "Clinician sign in" };

export default async function LoginPage() {
  const user = await getSessionUser().catch(() => null);
  if (user) redirect("/");

  return (
    <main className="min-h-screen lg:grid lg:grid-cols-[1.05fr_1fr]">
      <section className="relative hidden overflow-hidden bg-[#0b2f35] px-12 py-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div
          className="pointer-events-none absolute inset-0 opacity-70"
          style={{
            backgroundImage:
              "radial-gradient(600px 420px at 85% 10%, rgba(125,211,199,0.22), transparent 65%), radial-gradient(520px 420px at 0% 100%, rgba(14,116,144,0.55), transparent 60%)",
          }}
          aria-hidden="true"
        />
        <div className="relative">
          <div className="flex items-center gap-3">
            <BrandMark size="md" />
            <div>
              <div className="text-lg font-bold tracking-tight">CardioBridge</div>
              <div className="text-xs font-medium text-teal-100/70">ECG triage & consult handoff</div>
            </div>
          </div>
        </div>

        <div className="relative max-w-lg">
          <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-teal-200/25 bg-white/5 px-3 py-1.5 text-xs font-semibold text-teal-100">
            <span className="h-1.5 w-1.5 rounded-full bg-[#7dd3c7]" aria-hidden="true" />
            Human-in-the-loop clinical decision support
          </div>
          <h1 className="text-[38px] font-bold leading-[1.12] tracking-tight">
            Clean handoffs for 12-lead ECGs — without leaking patient identity.
          </h1>
          <p className="mt-5 text-[15px] leading-relaxed text-teal-50/75">
            Redact identifiers on-device, catch poor-quality strips before interpretation, and send a
            clinician-verified consult summary over low-bandwidth links.
          </p>
          <div className="mt-8 grid grid-cols-3 gap-3">
            {[
              ["On-device", "PII redaction before upload"],
              ["Quality-first", "Blur, glare & clipping gates"],
              ["Expiring", "Read-only handoff links"],
            ].map(([title, body]) => (
              <div key={title} className="rounded-2xl border border-white/10 bg-white/[0.06] p-3.5">
                <div className="text-[13px] font-semibold text-teal-50">{title}</div>
                <div className="mt-1 text-[11.5px] leading-snug text-teal-100/65">{body}</div>
              </div>
            ))}
          </div>
        </div>

        <p className="relative text-[11.5px] leading-relaxed text-teal-100/50">
          Built for privacy-by-design workflows aligned with the Nigeria Data Protection Act 2023. Not an autonomous
          diagnostic device.
        </p>
      </section>

      <section className="flex min-h-screen items-center justify-center bg-[#f4f7f7] px-4 py-10 sm:px-8">
        <div className="w-full max-w-[420px]">
          <div className="mb-8 flex items-center gap-3 lg:hidden">
            <BrandMark />
            <div>
              <div className="text-[17px] font-bold tracking-tight text-slate-900">CardioBridge</div>
              <div className="text-xs font-medium text-slate-500">ECG triage & consult handoff</div>
            </div>
          </div>
          <LoginForm />
          <p className="mt-6 text-center text-[11.5px] leading-relaxed text-slate-500">
            Protected clinical workstation. Access is limited to verified facility clinicians; sessions and link access
            are audited.
          </p>
        </div>
      </section>
    </main>
  );
}
