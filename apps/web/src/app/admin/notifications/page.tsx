import Link from "next/link";
import { PageHeader, Pager, SegmentLinks } from "@/components/admin/Page";
import { ActionForm } from "@/components/crm/ActionForm";
import { Bell, Checks } from "@/components/icons";
import { cardCls, EmptyState } from "@/components/ui";
import { parseFilters } from "@/lib/admin-filters";
import { requireRole } from "@/lib/authz";
import { listNotifications, unreadCount } from "@/lib/crm/notifications";
import { formatIst } from "@/lib/crm/options";
import { markReadAction } from "./actions";

export const dynamic = "force-dynamic";
const PER_PAGE = 50;

/**
 * In-app notifications for the signed-in user only: lead assignments, follow-ups due and overdue, upcoming site
 * visits, negotiation updates and closing deadlines. Email notifications wait for SMTP (owner decision 8).
 */
export default async function NotificationsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const me = await requireRole("agent");
  const sp = await searchParams;
  const unreadOnly = (Array.isArray(sp.show) ? sp.show[0] : sp.show) !== "all";
  const f = parseFilters(sp, {});
  const [{ rows, total }, unread] = await Promise.all([
    listNotifications(me.id, { unreadOnly, limit: PER_PAGE, offset: (f.page - 1) * PER_PAGE }),
    unreadCount(me.id),
  ]);
  const pages = Math.ceil(total / PER_PAGE);
  const href = (all: boolean, page?: number) => `/admin/notifications${all ? "?show=all" : ""}${page && page > 1 ? `${all ? "&" : "?"}page=${page}` : ""}`;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Notifications"
        description="Reminders and updates about your leads. Shown in the app only."
        actions={unread > 0 ? (
          <ActionForm action={markReadAction} submitLabel="Mark all as read" pendingLabel="Saving…" variant="secondary" size="md" icon={<Checks size={16} aria-hidden />} label="Mark all notifications read" />
        ) : undefined}
      />
      <SegmentLinks label="Show" items={[{ href: href(false), label: "Unread", active: unreadOnly, count: unread }, { href: href(true), label: "All", active: !unreadOnly }]} />
      {rows.length === 0 ? (
        <EmptyState icon={Bell} title={unreadOnly ? "You're all caught up" : "No notifications yet"}>
          {unreadOnly ? <Link href={href(true)} className="text-accent underline">Show all notifications</Link> : "Reminders appear here as follow-ups and visits come due."}
        </EmptyState>
      ) : (
        <ul className="space-y-2">
          {rows.map((n) => (
            <li key={n.id} data-notification={n.id} className={`${cardCls} flex flex-wrap items-center justify-between gap-3 p-3 ${n.read_at ? "" : "border-l-2 border-l-accent"}`}>
              <div className="min-w-0">
                <p className={`text-sm ${n.read_at ? "text-ink-2" : "font-semibold text-ink"}`}>
                  {n.link ? <Link href={n.link} className="hover:underline">{n.title}</Link> : n.title}
                </p>
                {n.body && <p className="text-sm text-ink-2">{n.body}</p>}
                <p className="text-xs text-ink-3">{formatIst(n.created_at)}</p>
              </div>
              {!n.read_at && (
                <ActionForm action={markReadAction} hidden={{ id: n.id }} submitLabel="Mark read" pendingLabel="…" variant="ghost" label={`Mark notification ${n.id} read`} />
              )}
            </li>
          ))}
        </ul>
      )}
      <Pager prev={f.page > 1 ? href(!unreadOnly, f.page - 1) : null} next={f.page < pages ? href(!unreadOnly, f.page + 1) : null} />
    </div>
  );
}
