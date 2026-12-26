import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, PageHeader, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { UserList } from "@/components/icons";
import { btn, EmptyState } from "@/components/ui";
import { requireRole } from "@/lib/authz";
import { agentWorkload } from "@/lib/crm/metrics";
import { formatIst } from "@/lib/crm/options";
import { canManageCrm, isAdmin } from "@/lib/crm/scope";

export const dynamic = "force-dynamic";

/**
 * Sales agents and their workload (editors and admins). Roles are managed on Users (admins); this page is about the
 * pipeline: open leads, overdue follow-ups, upcoming visits, deals won in the last 30 days.
 */
export default async function AgentsPage() {
  const me = await requireRole("agent");
  if (!canManageCrm(me)) notFound();
  const rows = await agentWorkload(me);
  return (
    <div className="space-y-6">
      <PageHeader
        title="Sales agents"
        description="Everyone who can be assigned leads (agents, and admins who take leads). Click a number to open the matching list."
        actions={isAdmin(me) ? <Link href="/admin/users?role=agent" className={btn({ variant: "secondary" })}>Manage agent accounts</Link> : undefined}
      />
      {rows.length === 0 ? (
        <EmptyState icon={UserList} title="No sales agents yet" action={isAdmin(me) ? <Link href="/admin/users" className={btn({ variant: "secondary", size: "sm" })}>Open Users</Link> : undefined}>
          Give a user the Agent role on the Users page to start assigning leads.
        </EmptyState>
      ) : (
        <div className={tableWrapCls}>
          <table className={tableCls}>
            <caption className="sr-only">Sales agents</caption>
            <thead>
              <tr>
                <th scope="col" className={thCls}>Agent</th><th scope="col" className={thCls}>Open leads</th><th scope="col" className={thCls}>New</th>
                <th scope="col" className={thCls}>Overdue follow-ups</th><th scope="col" className={thCls}>Upcoming visits</th>
                <th scope="col" className={thCls}>Won (30 days)</th><th scope="col" className={thCls}>Buyers</th><th scope="col" className={thCls}>Last sign-in</th>
              </tr>
            </thead>
            <tbody className={tbodyCls}>
              {rows.map((a) => (
                <tr key={a.id} data-agent={a.id}>
                  <td className={tdCls}>
                    <span className="font-medium text-ink">{a.label}</span>
                    <span className="ml-2 inline-flex gap-1">
                      {a.role === "admin" && <Badge tone="info">Admin</Badge>}
                      {!a.is_active && <Badge tone="danger">Disabled</Badge>}
                    </span>
                  </td>
                  <td className={tdCls}><Link className="text-accent underline" href={`/admin/leads?agent=${a.id}&segment=active`}>{a.open}</Link></td>
                  <td className={tdCls}><Link className="text-accent underline" href={`/admin/leads?agent=${a.id}&segment=new`}>{a.new_leads}</Link></td>
                  <td className={`${tdCls} ${a.overdue ? "font-semibold text-danger" : ""}`}><Link className="underline" href={`/admin/follow-ups?view=overdue&agent=${a.id}`}>{a.overdue}</Link></td>
                  <td className={tdCls}><Link className="text-accent underline" href={`/admin/site-visits?agent=${a.id}`}>{a.upcoming_visits}</Link></td>
                  <td className={tdCls}>{a.won_30}</td>
                  <td className={tdCls}><Link className="text-accent underline" href={`/admin/buyers?agent=${a.id}`}>{a.buyers}</Link></td>
                  <td className={`${tdCls} whitespace-nowrap text-ink-2`}>{formatIst(a.last_login_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
