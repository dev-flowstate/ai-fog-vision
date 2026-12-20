"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import { ArrowUpRight, Menu, X } from "lucide-react";
import { cx } from "@/components/ui";
import { SAFETY_NOTICE } from "@/lib/format";
import { StatusProvider, useStatus } from "./status-context";

export const NAV = [
  { href: "/", label: "Overview" },
  { href: "/live", label: "Live Camera" },
  { href: "/image", label: "Image Analysis" },
  { href: "/video", label: "Video Analysis" },
  { href: "/lanes", label: "Lane Assistance" },
  { href: "/visibility", label: "Visibility Monitor" },
  { href: "/lab", label: "Vision Lab" },
  { href: "/history", label: "Detection History" },
  { href: "/settings", label: "Settings" },
];

function Logo() {
  return (
    <Link href="/" className="flex items-center gap-2.5 border border-ink bg-panel px-3 h-11 shrink-0" aria-label="AI Fog Vision home">
      <span aria-hidden className="grid size-6 grid-cols-2 grid-rows-2 gap-[2px]">
        <span className="bg-ink" />
        <span className="bg-blue" />
        <span className="bg-lime border border-ink" />
        <span className="bg-ink" />
      </span>
      <span className="font-mono text-[13px] font-bold leading-none tracking-tight">
        FOG/
        <br />
        VISION
      </span>
    </Link>
  );
}

function StatusChip() {
  const { online, system } = useStatus();
  const device = system?.inference.device ?? "";
  const short = device.startsWith("CPU") ? "CPU" : device.split(" - ")[0] || "—";
  return (
    <div className="label flex h-11 items-center gap-2 border border-ink bg-panel px-3" role="status" aria-live="polite">
      <span className={cx("size-2.5 border border-ink", online ? "bg-ok" : "bg-danger")} aria-hidden />
      <span>{online ? "Backend online" : "Backend offline"}</span>
      {online && <span className="hidden text-muted md:inline">· {short}</span>}
    </div>
  );
}

function NavList({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <ul className="flex flex-col">
      {NAV.map((item, i) => {
        const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
        return (
          <li key={item.href}>
            <Link
              href={item.href}
              onClick={onNavigate}
              aria-current={active ? "page" : undefined}
              className={cx(
                "label flex h-11 items-center gap-3 border-b border-ink px-4",
                active ? "bg-blue text-white" : "bg-panel hover:bg-lime",
              )}
            >
              <span className={active ? "text-lime" : "text-blue"}>{String(i + 1).padStart(2, "0")}_</span>
              {item.label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function Footer() {
  const { online, system, models } = useStatus();
  const comps = models ? Object.values(models.components) : [];
  const loaded = comps.filter((c) => c.loaded).length;
  return (
    <footer className="border-t border-ink bg-panel no-print">
      <p className="border-b border-ink px-4 py-2.5 text-xs text-ink-2">
        <span className="label mr-2 text-danger">Safety</span>
        {SAFETY_NOTICE}
      </p>
      <div className="label flex flex-wrap items-stretch text-[10px]">
        <span className="flex items-center gap-2 border-r border-ink px-4 py-2">
          <span className={cx("size-2 rounded-full", online ? "bg-ok" : "bg-danger")} aria-hidden />
          {online ? "Connection secure · API online" : "API unreachable"}
        </span>
        <span className="flex-1 truncate border-r border-ink bg-blue px-4 py-2 text-white">
          Inference: {system?.inference.device ?? "unknown"}
        </span>
        <span className="border-r border-ink px-4 py-2">
          Models: {models ? `${loaded}/${comps.length}` : "—"}
        </span>
        <span className="px-4 py-2">v{system?.version ?? "—"}</span>
      </div>
    </footer>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <StatusProvider>
      <a href="#main" className="label sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:bg-lime focus:p-2">
        Skip to content
      </a>
      <div className="flex min-h-screen flex-col bg-grid">
        <header className="sticky top-0 z-30 border-b border-ink bg-paper/95 backdrop-blur-sm no-print">
          <div className="flex items-center gap-2 px-3 py-2 sm:px-4">
            <Logo />
            <div className="ml-auto flex items-center gap-2">
              <StatusChip />
              <Link
                href="/live"
                className="label hidden h-11 items-center gap-3 border border-ink bg-lime px-4 brut-shadow brut-press sm:flex"
              >
                Start live <ArrowUpRight className="size-4" aria-hidden />
              </Link>
              <button
                type="button"
                className="grid size-11 place-items-center border border-ink bg-panel lg:hidden"
                aria-label={open ? "Close menu" : "Open menu"}
                aria-expanded={open}
                onClick={() => setOpen((v) => !v)}
              >
                {open ? <X className="size-5" /> : <Menu className="size-5" />}
              </button>
            </div>
          </div>
          {open && (
            <nav className="border-t border-ink lg:hidden" aria-label="Main">
              <NavList onNavigate={() => setOpen(false)} />
            </nav>
          )}
        </header>
        <div className="flex flex-1">
          <nav className="sticky top-[61px] hidden h-[calc(100vh-61px)] w-60 shrink-0 overflow-y-auto border-r border-ink bg-panel lg:block no-print" aria-label="Main">
            <NavList />
            <div className="p-4">
              <div className="stripes h-3 opacity-80" aria-hidden />
              <p className="label mt-3 text-muted leading-relaxed">Visibility assistant.<br />Not a certified ADAS.</p>
            </div>
          </nav>
          <main id="main" className="min-w-0 flex-1 px-3 py-5 sm:px-6 sm:py-7">
            {children}
          </main>
        </div>
        <Footer />
      </div>
    </StatusProvider>
  );
}
