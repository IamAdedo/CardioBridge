export function BrandMark({ size = "md" }: { size?: "sm" | "md" | "lg" }) {
  const box = size === "lg" ? "h-12 w-12 rounded-2xl" : size === "sm" ? "h-8 w-8 rounded-lg" : "h-10 w-10 rounded-xl";
  const svg = size === "lg" ? 26 : size === "sm" ? 17 : 21;
  return (
    <span className={`inline-flex shrink-0 items-center justify-center bg-[#0b2f35] text-[#7dd3c7] ${box}`} aria-hidden="true">
      <svg width={svg} height={svg} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2 12h4l2.5-7 4 14 2.5-7H22" />
      </svg>
    </span>
  );
}

export function BrandLockup({ subtitle }: { subtitle?: string }) {
  return (
    <div className="flex items-center gap-2.5">
      <BrandMark />
      <div className="leading-tight">
        <div className="text-[17px] font-bold tracking-tight text-slate-900">CardioBridge</div>
        {subtitle ? <div className="text-[11px] font-medium text-slate-500">{subtitle}</div> : null}
      </div>
    </div>
  );
}
