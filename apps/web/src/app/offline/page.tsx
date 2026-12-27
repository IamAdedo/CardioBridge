import Link from "next/link";

export const metadata = { title: "Offline" };

export default function OfflinePage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#f4f7f7] p-6">
      <div className="cb-card w-full max-w-md p-8 text-center">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-900 text-teal-200">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M2 12h4l2.5-7 4 14 2.5-7H22" />
          </svg>
        </div>
        <h1 className="text-xl font-bold tracking-tight text-slate-900">You are offline</h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-600">
          CardioBridge needs a connection to triage ECGs and sync cases. Your captured frames stay on this device
          until you reconnect.
        </p>
        <Link
          href="/"
          className="cb-focus mt-6 inline-flex items-center justify-center rounded-xl bg-teal-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-950"
        >
          Try again
        </Link>
      </div>
    </main>
  );
}
