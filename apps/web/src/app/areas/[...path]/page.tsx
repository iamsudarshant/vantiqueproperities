import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Buildings, CheckCircle, Clock, MapTrifold, User, Warning } from "@/components/icons";
import { LinkChip } from "@/components/project/Chip";
import { PageHeader } from "@/components/project/PageHeader";
import { ListLimitNotice } from "@/components/project/ListLimitNotice";
import { Pagination } from "@/components/project/Pagination";
import { ProjectGrid } from "@/components/project/ProjectGrid";
import { StatGrid } from "@/components/project/StatCard";
import { btn, EmptyState } from "@/components/ui";
import { accessResolver, listFields, LOCKED_LABEL, publicFilters, redactCards } from "@/lib/access";
import { getCurrentUser } from "@/lib/auth";
import { getArea } from "@/lib/directory";
import { parseFilters } from "@/lib/filters";
import { listProjects } from "@/lib/projects";
import { guardPublicList } from "@/lib/public-list";
import { pageMeta } from "@/lib/seo/page-meta";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ path: string[] }>; searchParams: Promise<{ page?: string }> };

async function load(path: string[]) {
  if (path.length < 1 || path.length > 2) return null;
  return getArea(path[0], path[1]);
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { path } = await params;
  const a = await load(path);
  if (!a) return { title: "Area not found", robots: { index: false } };
  const name = a.child ? `${a.child.name}, ${a.district.name}` : `${a.district.name} district`;
  return pageMeta({
    title: `New projects in ${name}: RERA-registered`,
    description: `${a.stats.ongoing + a.stats.extended} ongoing MahaRERA-registered projects in ${name} from ${a.stats.developers} developers. Registry status, completion dates and sources.`,
    alternates: { canonical: `/areas/${path.join("/")}` },
  });
}

export default async function AreaPage({ params, searchParams }: Props) {
  const { path } = await params;
  const a = await load(path);
  if (!a) notFound();
  const page = parseFilters({ page: (await searchParams).page ?? "1" }).page;
  // Public visitors: cards follow the public-access policy (lib/access); a locked completion also drops the sort on it.
  // Page depth and the daily card budget are enforced by guardPublicList (lib/public-list).
  const user = await getCurrentUser();
  const access = await accessResolver(user);
  const raw = await guardPublicList({
    user, access, page, route: "/areas",
    load: (pg) => listProjects(publicFilters(parseFilters({ district: a.district.slug, ...(a.child ? { taluka: a.child.slug } : {}), sort: "completion_asc", page: String(pg) }), access)),
  });
  const list = { ...raw, items: redactCards(raw.items, access) };
  const name = a.child ? a.child.name : a.district.name;
  const base = `/areas/${a.district.slug}${a.child ? `/${a.child.slug}` : ""}`;
  const mapHref = `/?district=${a.district.slug}${a.child ? `&taluka=${a.child.slug}` : ""}`;
  const totalPages = list.totalPages;

  return (
    <main className="mx-auto max-w-6xl px-4 py-6 pb-24">
      <PageHeader
        crumbs={[
          { label: "Explore", href: "/" },
          ...(a.child ? [{ label: a.district.name, href: `/areas/${a.district.slug}` }, { label: a.child.name }] : [{ label: a.district.name }]),
        ]}
        eyebrow={a.child ? `${a.district.name} district` : "District"}
        title={`Projects in ${name}${a.child ? "" : " district"}`}
        description={<p>MahaRERA-registered projects{a.child ? ` in ${a.child.name}, ${a.district.name} district` : ""}, with registry status, completion dates and sources.</p>}
        actions={
          <Link href={mapHref} className={btn({ variant: "secondary" })}>
            <MapTrifold size={20} aria-hidden />
            Open on the map
          </Link>
        }
      />

      <div className="mt-6">
        <StatGrid
          label="Area statistics"
          items={[
            { label: "Ongoing", value: a.stats.ongoing, icon: Clock },
            { label: "Ongoing (extended)", value: a.stats.extended, icon: Warning },
            { label: "Completed", value: a.stats.completed, icon: CheckCircle },
            { label: "Units in ongoing", value: listFields(access).units ? a.stats.activeUnits : LOCKED_LABEL, hint: "Where filed", icon: Buildings },
            { label: "Developers", value: a.stats.developers, icon: User },
          ]}
        />
      </div>

      {a.children.length > 0 && (
        <section aria-labelledby="area-children" className="mt-8">
          <h2 id="area-children" className="text-lg font-semibold text-ink">Talukas &amp; wards</h2>
          <p className="mt-1 text-xs text-ink-2">Counts are ongoing projects.</p>
          <ul className="mt-3 flex flex-wrap gap-2">
            {a.children.map((c) => (
              <li key={c.slug}>
                <LinkChip href={`/areas/${a.district.slug}/${c.slug}`} label={c.name} count={c.active} countLabel="ongoing projects" />
              </li>
            ))}
          </ul>
        </section>
      )}

      {a.topDevelopers.length > 0 && (
        <section aria-labelledby="area-devs" className="mt-8">
          <h2 id="area-devs" className="text-lg font-semibold text-ink">Most active developers</h2>
          <p className="mt-1 text-xs text-ink-2">Counts are ongoing projects in {name}.</p>
          <ul className="mt-3 flex flex-wrap gap-2">
            {a.topDevelopers.map((d) => (
              <li key={d.slug}>
                <LinkChip href={`/developers/${d.slug}`} label={d.name} count={d.active} countLabel="ongoing projects" />
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="area-projects" className="mt-8">
        <h2 id="area-projects" className="text-lg font-semibold text-ink">
          Ongoing projects <span className="font-normal tabular-nums text-ink-2">({list.total.toLocaleString("en-IN")})</span>
        </h2>
        {list.limited && <ListLimitNotice kind={list.limited} />}
        <div className="mt-4">
          <ProjectGrid
            items={list.items}
            empty={
              list.limited ? false : <EmptyState icon={Buildings} title="No ongoing projects here" action={<Link href={mapHref} className={btn({ variant: "secondary", size: "sm" })}>Open on the map</Link>}>
                No ongoing MahaRERA-registered projects are published for {name} yet.
              </EmptyState>
            }
          />
        </div>
        <Pagination
          page={list.page}
          totalPages={totalPages}
          prevHref={list.page > 1 ? `${base}?page=${list.page - 1}` : null}
          nextHref={list.page < totalPages ? `${base}?page=${list.page + 1}` : null}
        />
      </section>

      <p className="mt-8 text-xs text-ink-3">Registry data: AskRera analysis of MahaRERA filings (CC BY 4.0). Boundaries © OpenStreetMap contributors.</p>
    </main>
  );
}
