import { requireRole } from "@/lib/authz";
import Link from "next/link";
import { PageHeader, Pager, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { Buildings, Eye, EyeSlash, MagnifyingGlass, Plus } from "@/components/icons";
import { btn, EmptyState, inputCls, LocationBadge, StatusChip } from "@/components/ui";
import { searchProjectsAdmin } from "@/lib/admin-projects";
import { pageParam } from "@/lib/paging";

export const dynamic = "force-dynamic";

export default async function AdminProjects({ searchParams }: { searchParams: Promise<{ q?: string; page?: string; added?: string }> }) {
  // Agents may edit field data (location, contacts, configurations, media, documents) and add draft projects (2026-12-16).
  await requireRole("agent");
  const sp = await searchParams;
  const q = (sp.q ?? "").slice(0, 100);
  const added = sp.added === "1";
  const page = pageParam(sp.page);
  const rows = await searchProjectsAdmin(q, page, { staffAdded: added });
  const qs = (p: number) => `?q=${encodeURIComponent(q)}${added ? "&added=1" : ""}&page=${p}`;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Projects"
        description="Find a project to correct its details, place its pin (GPS on site), add contacts, configurations, photos, videos and documents, or add a new project for a developer."
        actions={
          <Link href="/admin/projects/new" className={btn({ variant: "primary" })}>
            <Plus size={20} aria-hidden /> New project
          </Link>
        }
      />

      <form role="search" className="flex max-w-xl flex-col gap-2 sm:flex-row sm:items-end">
        <div className="w-full">
          <label htmlFor="project-q" className="block text-sm font-medium text-ink">Search projects</label>
          <input id="project-q" name="q" defaultValue={q} placeholder="e.g. 72 West or P51700012345" className={`${inputCls} mt-1`} aria-describedby="project-q-hint" />
          <p id="project-q-hint" className="mt-1 text-xs text-ink-3">Name, slug or an exact RERA ID.</p>
          <label className="mt-2 flex items-center gap-2 text-sm text-ink-2">
            <input type="checkbox" name="added" value="1" defaultChecked={added} className="h-4 w-4 rounded border-line-strong accent-accent" />
            Only projects added by staff (no MahaRERA registration)
          </label>
        </div>
        <button className={btn({ variant: "primary", className: "sm:mb-5" })}>
          <MagnifyingGlass size={20} aria-hidden />
          Search
        </button>
      </form>

      {rows.length === 0 ? (
        <EmptyState
          icon={Buildings}
          title={q ? `No projects match “${q}”` : "No projects yet"}
          action={q ? <Link href="/admin/projects" className={btn({ variant: "secondary", size: "sm" })}>Clear search</Link> : undefined}
        >
          {q ? "Check the spelling, or search by an exact RERA ID." : "Projects are created when a registry import is published."}
        </EmptyState>
      ) : (
        <div className={tableWrapCls}>
          <table className={tableCls}>
            <caption className="sr-only">Projects{q ? ` matching ${q}` : ""}, page {page}</caption>
            <thead>
              <tr>
                <th scope="col" className={thCls}>Project</th>
                <th scope="col" className={thCls}>District</th>
                <th scope="col" className={thCls}>Status</th>
                <th scope="col" className={thCls}>Location</th>
                <th scope="col" className={thCls}>Public page</th>
              </tr>
            </thead>
            <tbody className={tbodyCls}>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className={`${tdCls} min-w-56`}>
                    <Link href={`/admin/projects/${r.id}`} className="font-medium text-accent underline">{r.name}</Link>
                  </td>
                  <td className={`${tdCls} whitespace-nowrap text-ink-2`}>{r.district ?? "Unavailable"}</td>
                  <td className={tdCls}><StatusChip status={r.status} /></td>
                  <td className={`${tdCls} whitespace-nowrap`}><LocationBadge status={r.location_status as "verified" | "geocoded" | "pending"} /></td>
                  <td className={`${tdCls} whitespace-nowrap`}>
                    {r.is_published ? (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-verified"><Eye size={16} aria-hidden />Published</span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-ink-3"><EyeSlash size={16} aria-hidden />Unpublished</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Pager prev={page > 1 ? qs(page - 1) : null} next={rows.length === 50 ? qs(page + 1) : null} />
    </div>
  );
}
