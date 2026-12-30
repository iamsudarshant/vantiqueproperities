"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ComponentType } from "react";
import type { Role } from "@/lib/auth";
import {
  AddressBook, Bell, Bug, Buildings, CalendarCheck, Certificate, ChartBar, ClockCounterClockwise, CurrencyInr, FileCsv, Files, FlowArrow, Gavel,
  Handshake, Heartbeat, IdentificationCard, Images, Kanban, ListChecks, LockKey, MapPin, Newspaper, NotePencil, PersonSimpleWalk, Play, Scales, SealCheck,
  ShieldWarning, Sparkle, SquaresFour, Target, UploadSimple, UserCircle, UserList, UsersThree,
  type IconProps,
} from "../icons";

/**
 * Visibility: `agent` items are the only ones agents see; items without flags are for editors and admins; `admin`
 * items are admin-only. Pages still guard themselves (requireRole) - the nav is only a convenience.
 */
type NavItem = { href: string; label: string; icon: ComponentType<IconProps>; agent?: boolean; admin?: boolean; badge?: "notifications" };
type NavGroup = { label: string | null; items: NavItem[] };

const GROUPS: NavGroup[] = [
  { label: null, items: [{ href: "/admin", label: "Dashboard", icon: SquaresFour, agent: true }] },
  {
    // Spec §4.2 order.
    label: "CRM",
    items: [
      { href: "/admin/buyers", label: "Buyers", icon: AddressBook, agent: true },
      { href: "/admin/leads", label: "Leads", icon: Target, agent: true },
      { href: "/admin/leads/board", label: "Kanban board", icon: Kanban, agent: true },
      { href: "/admin/follow-ups", label: "Follow-ups", icon: CalendarCheck, agent: true },
      { href: "/admin/site-visits", label: "Site visits", icon: PersonSimpleWalk, agent: true },
      { href: "/admin/negotiations", label: "Negotiations", icon: Handshake, agent: true },
      { href: "/admin/closing", label: "Docs & closing", icon: SealCheck, agent: true },
      { href: "/admin/agents", label: "Sales agents", icon: UserList },
      { href: "/admin/reports", label: "Reports & analytics", icon: ChartBar },
      { href: "/admin/notifications", label: "Notifications", icon: Bell, agent: true, badge: "notifications" },
      { href: "/admin/users", label: "Users", icon: UsersThree, admin: true },
    ],
  },
  {
    label: "Data & content",
    items: [
      { href: "/admin/projects", label: "Projects", icon: Buildings, agent: true },
      { href: "/admin/imports", label: "Imports", icon: UploadSimple },
      { href: "/admin/locations", label: "Location review", icon: MapPin },
      { href: "/admin/data-quality", label: "Data quality", icon: ListChecks },
      { href: "/admin/enrichment", label: "Enrichment", icon: Sparkle },
      { href: "/admin/assets", label: "Assets", icon: Images },
      { href: "/admin/media-sources", label: "Media sources", icon: Images },
      { href: "/admin/rera", label: "RERA capture", icon: Certificate },
      { href: "/admin/source-files", label: "Source files", icon: Files, agent: true },
      { href: "/admin/promoters", label: "Promoters", icon: IdentificationCard },
      { href: "/admin/developers", label: "Developer mapping", icon: UsersThree },
      { href: "/admin/review", label: "Review queue", icon: Scales },
      { href: "/admin/legal", label: "Legal records", icon: Gavel },
      { href: "/admin/data-imports", label: "Data imports", icon: FileCsv },
      { href: "/admin/market", label: "Market data", icon: CurrencyInr, agent: true },
      { href: "/admin/pipeline", label: "Pipeline", icon: FlowArrow },
      { href: "/admin/jobs", label: "Jobs", icon: Play, admin: true },
      { href: "/admin/launch", label: "Launch checklist", icon: ListChecks, admin: true },
      { href: "/admin/content/blog", label: "Blog", icon: NotePencil },
      { href: "/admin/content", label: "Site content", icon: Newspaper },
      { href: "/admin/public-access", label: "Public access", icon: LockKey, admin: true },
      { href: "/admin/security", label: "Security", icon: ShieldWarning, admin: true },
      { href: "/admin/audit", label: "Audit log", icon: ClockCounterClockwise },
      { href: "/admin/health", label: "Health", icon: Heartbeat, admin: true },
      { href: "/admin/errors", label: "Errors", icon: Bug, admin: true },
    ],
  },
];

function visible(n: NavItem, role: Role) {
  if (role === "agent") return !!n.agent;
  if (n.admin) return role === "admin";
  return true;
}

const ROLE_LABEL: Record<Role, string> = { user: "User", agent: "Agent", editor: "Editor", admin: "Admin" };
const ALL_HREFS = GROUPS.flatMap((g) => g.items.map((i) => i.href));

/** The most specific nav href that matches the path (so /admin/leads/board highlights "Kanban board", not "Leads"). */
function activeHref(pathname: string): string | null {
  if (pathname === "/admin") return "/admin";
  let best: string | null = null;
  for (const h of ALL_HREFS) {
    if (h === "/admin") continue;
    if ((pathname === h || pathname.startsWith(`${h}/`)) && (!best || h.length > best.length)) best = h;
  }
  return best;
}

/**
 * Admin navigation, grouped (CRM, Data & content). Mobile: a sticky, horizontally scrollable tab bar under the site
 * header (groups flow inline). Desktop (md+): a sticky sidebar with group headings, icons and a signed-in footer.
 * `unread` is the signed-in user's unread notification count (shown as a badge on Notifications).
 */
export function AdminNav({ role, email, unread = 0 }: { role: Role; email: string; unread?: number }) {
  const pathname = usePathname() ?? "";
  const current = activeHref(pathname);
  const groups = GROUPS.map((g) => ({ ...g, items: g.items.filter((n) => visible(n, role)) })).filter((g) => g.items.length > 0);

  return (
    <div className="sticky top-14 z-20 -mx-4 border-b border-line bg-surface-2/95 px-4 backdrop-blur md:top-20 md:mx-0 md:max-h-[calc(100vh-6rem)] md:self-start md:overflow-y-auto md:border-0 md:bg-transparent md:px-0 md:backdrop-blur-none">
      <nav aria-label="Admin">
        <p className="mb-2 hidden px-3 text-[11px] font-semibold uppercase tracking-[0.12em] text-accent md:block">Admin</p>
        {/* relative: the scroll box is the containing block for sr-only (absolute) spans, so they cannot widen the page on mobile. */}
        <div className="relative flex gap-1 overflow-x-auto md:block md:space-y-4 md:overflow-visible">
          {groups.map((g) => (
            <div key={g.label ?? "top"} className="flex shrink-0 gap-1 md:block" role="group" aria-label={g.label ?? undefined}>
              {g.label && <p className="hidden px-3 pb-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3 md:block">{g.label}</p>}
              <ul className="flex gap-1 md:flex-col">
                {g.items.map((n) => {
                  const active = current === n.href;
                  const Icon = n.icon;
                  const count = n.badge === "notifications" ? unread : 0;
                  return (
                    <li key={n.href} className="shrink-0">
                      <Link
                        href={n.href}
                        aria-current={active ? "page" : undefined}
                        className={`tap flex min-h-11 items-center gap-2 whitespace-nowrap border-b-2 px-3 py-3 text-sm font-medium transition-colors duration-150 md:min-h-10 md:rounded-md md:border-b-0 md:border-l-2 md:py-2 ${
                          active
                            ? "border-accent text-ink md:bg-accent-soft md:text-accent-strong"
                            : "border-transparent text-ink-2 hover:text-ink md:hover:bg-surface md:hover:shadow-xs"
                        }`}
                      >
                        <Icon size={20} weight={active ? "fill" : "regular"} aria-hidden className={active ? "text-accent" : "text-ink-3"} />
                        {n.label}
                        {count > 0 && (
                          <span className="ml-auto rounded-full bg-accent px-1.5 text-[11px] font-semibold tabular-nums text-on-accent" data-unread={count}>
                            {count > 99 ? "99+" : count}
                            <span className="sr-only"> unread</span>
                          </span>
                        )}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      </nav>
      <div className="mt-6 hidden border-t border-line px-3 pt-4 md:block">
        <p className="flex items-center gap-1.5 text-xs font-medium text-ink-2">
          <UserCircle size={16} aria-hidden className="text-ink-3" />
          Signed in as
        </p>
        <p className="wrap-anywhere mt-1 text-sm text-ink">{email}</p>
        <p className="mt-1.5">
          <span className="inline-flex rounded-full bg-surface-3 px-2 py-0.5 text-xs font-medium text-ink-2">{ROLE_LABEL[role]}</span>
        </p>
      </div>
    </div>
  );
}
