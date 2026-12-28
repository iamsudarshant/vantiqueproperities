import type { Metadata } from "next";
import Link from "next/link";
import { ChipNav, ProjectIndexCardView, SearchBox } from "@/components/directory/DirectoryUI";
import { Buildings, MapTrifold } from "@/components/icons";
import { PageHeader } from "@/components/project/PageHeader";
import { ListLimitNotice } from "@/components/project/ListLimitNotice";
import { Pagination } from "@/components/project/Pagination";
import { btn, EmptyState, inputCls } from "@/components/ui";
import { PRIORITY_AREAS } from "@/lib/area-rank";
import { accessResolver, redactCards, searchScope } from "@/lib/access";
import { getCurrentUser } from "@/lib/auth";
import { listProjectIndex } from "@/lib/developer-directory";
import { directoryHref, projectIndexSchema } from "@/lib/directory-core";
import { listDistricts } from "@/lib/directory";
import { guardPublicList } from "@/lib/public-list";
import { pageMeta } from "@/lib/seo/page-meta";

export const dynamic = "force-dynamic";

type SP = Promise<Record<string, string | string[] | undefined>>;

const STATUS_OPTIONS = [
  { value: "active", label: "Ongoing" },
  { value: "completed", label: "Completed" },
  { value: "inactive", label: "Lapsed / deregistered" },
] as const;

export async function generateMetadata({ searchParams }: { searchParams: SP }): Promise<Metadata> {
  const p = projectIndexSchema.parse(await searchParams);
  const area = PRIORITY_AREAS.find((a) => a.key === p.area)?.label;
  const filtered = !!(p.q || p.status || p.district || p.page > 1);
  return pageMeta({
    title: area ? `Projects in ${area}: MahaRERA-registered` : "Projects: search MahaRERA-registered projects in MMR",
    description: `Search ${area ? `${area}'s ` : ""}MahaRERA-registered residential and commercial projects in the Mumbai Metropolitan Region by project name, developer or address.`,
    alternates: { canonical: area && !filtered ? `/projects?area=${p.area}` : "/projects" },
    robots: filtered ? { index: false, follow: true } : undefined,
  });
}

export default async function ProjectsIndexPage({ searchParams }: { searchParams: SP }) {
  const p = projectIndexSchema.parse(await searchParams);
  const user = await getCurrentUser();
  const access = await accessResolver(user);
  // Public visitors: cards follow the public-access policy (lib/access), the search skips a locked street address /
  // PIN code (searchScope), and page depth + the daily card budget apply (lib/public-list).
  const scope = searchScope(access);
  const [index, districts] = await Promise.all([
    guardPublicList({ user, access, page: p.page, route: "/projects", load: (pg) => listProjectIndex({ ...p, page: pg }, { address: scope.address, addressLockedIds: scope.addressLockedIds }) }),
    listDistricts(),
  ]);
  const { total, page, totalPages } = index;
  const items = redactCards(index.items, access);
  const base = { q: p.q, area: p.area, status: p.status, district: p.district };
  const href = (over: Partial<Record<keyof typeof base | "page", string | number | null>>) => directoryHref("/projects", { ...base, page: null, ...over });
  const areaLabel = PRIORITY_AREAS.find((a) => a.key === p.area)?.label ?? null;
  const filtered = !!(p.q || p.area || p.status || p.district);

  return (
    <main className="mx-auto max-w-6xl px-4 py-6 pb-24">
      <PageHeader
        crumbs={[{ label: "Explore", href: "/" }, { label: "Projects" }]}
        title={areaLabel ? `Projects in ${areaLabel}` : "Projects"}
        description={<p>Every MahaRERA-registered project we track in the Mumbai Metropolitan Region. Search by project name, developer or {scope.address ? "address" : "area"}.</p>}
        actions={
          <Link href="/" className={btn({ variant: "secondary" })}>
            <MapTrifold size={20} aria-hidden /> Map view
          </Link>
        }
      />

      <div className="mt-5 space-y-4">
        <SearchBox
          id="pq" label="Search projects" value={p.q}
          placeholder={scope.address ? "Project, developer, road or area, e.g. “Lodha”, “S V Road”" : "Project, developer or area, e.g. “Lodha”, “Malad”"}
          hidden={{ area: p.area, status: p.status, district: p.district }}
          hint="A MahaRERA ID (P518…) finds its project directly."
        />
        <ChipNav
          label="Filter by area"
          scroll
          items={[
            { href: href({ area: null }), label: "All areas", active: !p.area },
            ...PRIORITY_AREAS.map((a) => ({ href: href({ area: a.key }), label: a.label, active: p.area === a.key })),
          ]}
        />
        <form aria-label="More filters" className="flex flex-wrap items-end gap-3">
          {p.q && <input type="hidden" name="q" value={p.q} />}
          {p.area && <input type="hidden" name="area" value={p.area} />}
          <div>
            <label htmlFor="pstatus" className="block text-sm font-medium text-ink">Status</label>
            <select id="pstatus" name="status" defaultValue={p.status ?? ""} className={`${inputCls} mt-1 w-48`}>
              <option value="">All statuses</option>
              {STATUS_OPTIONS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="pdistrict" className="block text-sm font-medium text-ink">District</label>
            <select id="pdistrict" name="district" defaultValue={p.district ?? ""} className={`${inputCls} mt-1 w-56`}>
              <option value="">All districts</option>
              {districts.filter((d) => d.total > 0).map((d) => <option key={d.slug} value={d.slug}>{d.name}</option>)}
            </select>
          </div>
          <button type="submit" className={btn({ variant: "secondary" })}>Apply</button>
        </form>
      </div>

      {index.limited && <ListLimitNotice kind={index.limited} />}
      <div className="mt-6">
        <p className="mb-3 text-sm text-ink-2" role="status">
          <span className="font-semibold tabular-nums text-ink">{total.toLocaleString("en-IN")}</span> project{total === 1 ? "" : "s"}
          {p.q && <> matching “{p.q}”</>}
          {areaLabel && <> in {areaLabel}</>}
          {filtered && (
            <>
              {" · "}
              <Link href="/projects" className="font-medium text-accent underline underline-offset-2 hover:text-ink">Clear filters</Link>
            </>
          )}
        </p>
        {index.limited ? null : items.length === 0 ? (
          <EmptyState
            icon={Buildings}
            title="No projects found"
            action={
              <span className="flex flex-wrap justify-center gap-2">
                {p.q && <Link href={directoryHref("/developers", { q: p.q })} className={btn({ variant: "primary", size: "sm" })}>Search developers for “{p.q}”</Link>}
                <Link href="/projects" className={btn({ variant: "secondary", size: "sm" })}>Show all projects</Link>
              </span>
            }
          >
            {p.q ? "Try fewer words or a different spelling." : "No projects match these filters."}
          </EmptyState>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((x) => <ProjectIndexCardView key={x.id} p={x} />)}
          </ul>
        )}
      </div>

      <Pagination page={page} totalPages={totalPages} prevHref={page > 1 ? href({ page: page - 1 }) : null} nextHref={page < totalPages ? href({ page: page + 1 }) : null} />
    </main>
  );
}
