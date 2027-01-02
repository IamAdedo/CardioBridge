"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import {
  Building2,
  FileText,
  FolderOpen,
  LayoutDashboard,
  LogOut,
  ScanLine,
  ShieldCheck,
  Users,
} from "lucide-react";
import type { SessionUser } from "@/lib/types";
import { roleLabel } from "@/lib/clinical";
import { BrandLockup } from "./BrandMark";

const NAV_ITEMS = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard, exact: true, adminOnly: false },
  { href: "/capture", label: "Capture ECG", icon: ScanLine, exact: false, adminOnly: false },
  { href: "/cases", label: "Cases", icon: FolderOpen, exact: false, adminOnly: false },
  { href: "/security", label: "Security", icon: ShieldCheck, exact: false, adminOnly: false },
  { href: "/admin/clinicians", label: "Clinicians", icon: Users, exact: false, adminOnly: true },
  { href: "/admin/audit", label: "Audit trail", icon: FileText, exact: false, adminOnly: true },
];

function initials(name: string): string {
  const parts = name
    .replace(/^(dr\.?|prof\.?|mr\.?|mrs\.?|ms\.?)\s+/i, "")
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "CB";
  return `${parts[0][0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase();
}

function isActive(pathname: string, href: string, exact: boolean): boolean {
  if (exact) return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function AppShell({ user, children }: { user: SessionUser; children: React.ReactNode }) {
  const pathname = usePathname() ?? "/";
  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);
  const navItems = NAV_ITEMS.filter((item) => !item.adminOnly || user.role === "admin");

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      router.replace("/login");
      router.refresh();
    }
  }

  return (
    <div className="cb-app-bg min-h-screen">
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-64 flex-col border-r border-slate-200/80 bg-white/90 px-4 py-5 backdrop-blur lg:flex">
        <Link href="/" className="cb-focus rounded-xl px-1 py-1">
          <BrandLockup subtitle="ECG triage & handoff" />
        </Link>

        <div className="mt-5 flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/80 px-3 py-2.5">
          <Building2 className="h-4 w-4 shrink-0 text-teal-700" aria-hidden="true" />
          <div className="min-w-0 leading-tight">
            <div className="text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">Facility</div>
            <div className="truncate text-[13px] font-semibold text-slate-800">{user.facility_code}</div>
          </div>
        </div>

        <nav className="mt-6 flex flex-col gap-1" aria-label="Primary">
          {navItems.map((item) => {
            const active = isActive(pathname, item.href, item.exact);
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`cb-focus flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold transition ${
                  active
                    ? "bg-teal-900 text-white shadow-sm"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                <Icon className={`h-[18px] w-[18px] ${active ? "text-teal-200" : "text-slate-400"}`} aria-hidden="true" />
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="mt-auto space-y-3">
          <div className="rounded-xl border border-teal-100 bg-teal-50/70 p-3.5">
            <div className="flex items-center gap-2 text-[12.5px] font-semibold text-teal-950">
              <ShieldCheck className="h-4 w-4 text-teal-700" aria-hidden="true" />
              Zero-PII boundary
            </div>
            <p className="mt-1.5 text-[11.5px] leading-relaxed text-teal-900/75">
              Patient identifiers are redacted on-device. Metadata is stripped before any upload leaves the browser.
            </p>
          </div>

          <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-900 text-xs font-bold text-teal-200">
              {initials(user.full_name)}
            </div>
            <div className="min-w-0 flex-1 leading-tight">
              <div className="truncate text-[13px] font-semibold text-slate-800">{user.full_name}</div>
              <div className="truncate text-[11px] text-slate-500">{roleLabel(user.role)}</div>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              disabled={loggingOut}
              title="Sign out"
              aria-label="Sign out"
              className="cb-focus rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </aside>

      <div className="lg:pl-64">
        <header className="sticky top-0 z-30 flex items-center justify-between border-b border-slate-200/70 bg-white/90 px-4 py-3 backdrop-blur lg:hidden">
          <Link href="/" className="cb-focus rounded-lg">
            <BrandLockup />
          </Link>
          <div className="flex items-center gap-2">
            <span className="hidden rounded-full border border-teal-100 bg-teal-50 px-2.5 py-1 text-[11px] font-semibold text-teal-800 xs:inline">
              {user.facility_code}
            </span>
            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-slate-900 text-[11px] font-bold text-teal-200">
              {initials(user.full_name)}
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1240px] px-4 pb-28 pt-5 sm:px-6 lg:px-8 lg:pb-10 lg:pt-8">{children}</main>
      </div>

      <nav
        className="fixed inset-x-0 bottom-0 z-40 grid border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden"
        style={{ gridTemplateColumns: `repeat(${navItems.length}, minmax(0, 1fr))` }}
        aria-label="Mobile primary"
      >
        {navItems.map((item) => {
          const active = isActive(pathname, item.href, item.exact);
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={`flex flex-col items-center gap-1 py-2.5 text-[11px] font-semibold ${
                active ? "text-teal-800" : "text-slate-500"
              }`}
            >
              <Icon className={`h-5 w-5 ${active ? "text-teal-800" : "text-slate-400"}`} aria-hidden="true" />
              {item.label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
