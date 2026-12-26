"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { List, ListBullets, MapTrifold, SquaresFour, Buildings, HardHat, SignOut, X } from "./icons";
import { signOutAction } from "@/app/login/actions";

export const PRIMARY_NAV = [
  { href: "/", label: "Explore", icon: MapTrifold, match: (p: string) => p === "/" || p.startsWith("/compare") },
  { href: "/projects", label: "Projects", icon: ListBullets, match: (p: string) => p === "/projects" || p.startsWith("/projects/") },
  { href: "/developers", label: "Developers", icon: Buildings, match: (p: string) => p.startsWith("/developers") },
  { href: "/builders", label: "Builders", icon: HardHat, match: (p: string) => p.startsWith("/builders") },
  { href: "/areas", label: "Areas", icon: SquaresFour, match: (p: string) => p.startsWith("/areas") },
];

/** Desktop inline nav with active state. */
export function DesktopNav() {
  const path = usePathname();
  return (
    <nav aria-label="Primary" className="hidden h-full items-stretch gap-1 text-sm md:flex">
      {PRIMARY_NAV.map((n) => {
        const active = n.match(path);
        return (
          <Link
            key={n.href}
            href={n.href}
            aria-current={active ? "page" : undefined}
            className={`relative flex min-w-11 items-center justify-center border-b-2 px-3 pt-0.5 font-medium transition-colors duration-150 ${active ? "border-accent text-ink" : "border-transparent text-ink-2 hover:border-line-strong hover:text-ink"}`}
          >
            {n.label}
          </Link>
        );
      })}
    </nav>
  );
}

/** Mobile menu: disclosure panel with all links (primary nav is hidden below md). */
export function MobileNav({ accountHref, accountLabel, showAdmin }: { accountHref: string; accountLabel: string; showAdmin: boolean }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [lastPath, setLastPath] = useState(path);

  // Close when the route changes (state reset during render; no effect needed).
  if (lastPath !== path) {
    setLastPath(path);
    setOpen(false);
  }

  useEffect(() => {
    if (!open) return;
    panelRef.current?.querySelector<HTMLElement>("a")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        btnRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <div className="md:hidden">
      <button
        ref={btnRef}
        type="button"
        aria-expanded={open}
        aria-controls="mobile-nav"
        aria-label={open ? "Close menu" : "Open menu"}
        onClick={() => setOpen((o) => !o)}
        className="tap grid h-11 w-11 place-items-center rounded-md text-ink transition-colors duration-150 hover:bg-surface-2"
      >
        {open ? <X size={22} aria-hidden /> : <List size={22} aria-hidden />}
      </button>
      {open && (
        <div ref={panelRef} id="mobile-nav" className="absolute inset-x-0 top-14 z-50 border-b border-line bg-surface px-4 pb-4 pt-2 shadow-lg">
          <nav aria-label="Primary">
            <ul className="space-y-0.5">
              {PRIMARY_NAV.map((n) => {
                const active = n.match(path);
                const Icon = n.icon;
                return (
                  <li key={n.href}>
                    <Link href={n.href} aria-current={active ? "page" : undefined} className={`tap -mx-2 flex min-h-11 items-center gap-3 rounded-md border-l-2 px-2 py-3 text-base font-medium ${active ? "border-accent bg-accent-soft text-accent-strong" : "border-transparent text-ink hover:bg-surface-2"}`}>
                      <Icon size={20} aria-hidden /> {n.label}
                    </Link>
                  </li>
                );
              })}
              {showAdmin && (
                <li><Link href="/admin" className="tap -mx-2 flex min-h-11 items-center gap-3 rounded-md px-2 py-3 text-base font-medium text-ink hover:bg-surface-2">Admin</Link></li>
              )}
              <li><Link href={accountHref} className="tap -mx-2 flex min-h-11 items-center gap-3 rounded-md px-2 py-3 text-base font-medium text-ink hover:bg-surface-2">{accountLabel}</Link></li>
              {showAdmin && (
                <li>
                  <form action={signOutAction}>
                    <button type="submit" className="tap -mx-2 flex min-h-11 w-full items-center gap-3 rounded-md px-2 py-3 text-left text-base font-medium text-ink hover:bg-surface-2" data-mobile-signout>
                      <SignOut size={20} aria-hidden /> Sign out
                    </button>
                  </form>
                </li>
              )}
            </ul>
          </nav>
        </div>
      )}
    </div>
  );
}
