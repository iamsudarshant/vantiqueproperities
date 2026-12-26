import type { Metadata } from "next";
import Link from "next/link";
import { Badge, PageHeader, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { Briefcase, Plus } from "@/components/icons";
import { btn, EmptyState } from "@/components/ui";
import { requireRole } from "@/lib/authz";
import { EMPLOYMENT_LABEL } from "@/lib/content/content-schema";
import { adminListCareers } from "@/lib/content/store";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Careers" };

const TONE = { open: "verified", draft: "neutral", closed: "info" } as const;

export default async function AdminCareersList({ searchParams }: { searchParams: Promise<{ deleted?: string }> }) {
  await requireRole("editor");
  const [rows, sp] = await Promise.all([adminListCareers(), searchParams]);
  return (
    <div className="space-y-6">
      <PageHeader
        back={{ href: "/admin/content", label: "Site content" }}
        title="Careers"
        description="Only openings with status Open appear on /careers. With none open, the page says so and shows the careers email from Settings (if set)."
        actions={<Link href="/admin/content/careers/new" className={btn({ variant: "primary" })}><Plus size={18} aria-hidden />New opening</Link>}
      />
      {sp.deleted && <p role="status" className="rounded-md bg-verified-soft px-3 py-2 text-sm font-medium text-verified">Opening deleted.</p>}
      {rows.length === 0 ? (
        <EmptyState icon={Briefcase} title="No openings">Add a real opening with “New opening” when you are hiring.</EmptyState>
      ) : (
        <div className={tableWrapCls}>
          <table className={tableCls}>
            <thead><tr><th scope="col" className={thCls}>Role</th><th scope="col" className={thCls}>Type</th><th scope="col" className={thCls}>Location</th><th scope="col" className={thCls}>Status</th></tr></thead>
            <tbody className={tbodyCls}>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className={tdCls}><Link href={`/admin/content/careers/${r.id}`} className="font-medium text-ink underline-offset-2 hover:underline">{r.title}</Link></td>
                  <td className={tdCls}>{EMPLOYMENT_LABEL[r.employmentType]}</td>
                  <td className={tdCls}>{r.location ?? "–"}</td>
                  <td className={tdCls}><Badge tone={TONE[r.status]}>{r.status.charAt(0).toUpperCase() + r.status.slice(1)}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
