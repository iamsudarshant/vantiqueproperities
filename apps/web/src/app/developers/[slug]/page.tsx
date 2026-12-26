import { Collapsible } from "@/components/Collapsible";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowSquareOut, Buildings, CheckCircle, Clock, MagnifyingGlass, MapTrifold, Stack, UsersThree, Warning } from "@/components/icons";
import { PageHeader } from "@/components/project/PageHeader";
import { ListLimitNotice } from "@/components/project/ListLimitNotice";
import { Pagination } from "@/components/project/Pagination";
import { ProjectGrid } from "@/components/project/ProjectGrid";
import { StatGrid } from "@/components/project/StatCard";
import { PromoterRegistrySection } from "@/components/profile/PromoterRegistry";
import { btn, EmptyState } from "@/components/ui";
import { accessResolver, listFields, LOCKED_LABEL, publicFilters, redactCards } from "@/lib/access";
import { getCurrentUser } from "@/lib/auth";
import { confirmedBrandOfPromoter, getBrand, listBrandProjects } from "@/lib/developer-directory";
import { directoryHref } from "@/lib/directory-core";
import { getDeveloper } from "@/lib/directory";
import { parseFilters } from "@/lib/filters";
import { LegalSection } from "@/components/profile/LegalSection";
import { LockedValue } from "@/components/dossier/locked";
import { pageParam } from "@/lib/paging";
import { getPromoterProfile } from "@/lib/profile";
import { listProjects } from "@/lib/projects";
import { guardPublicList } from "@/lib/public-list";
import { optimizedSrc } from "@/lib/image-url";
import { pageMeta } from "@/lib/seo/page-meta";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ all?: string; page?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const slug = (await params).slug;
  const d = await getDeveloper(slug);
  if (d) {
    return pageMeta({
      title: `${d.name}: MahaRERA projects in MMR`,
      description: `${d.name}: ${d.projects} MahaRERA-registered projects in the Mumbai Metropolitan Region (${d.active} ongoing). Registry data with sources.`,
      alternates: { canonical: `/developers/${d.slug}` },
    });
  }
  const b = await getBrand(slug);
  if (!b) return { title: "Developer not found", robots: { index: false } };
  const known = b.knownFor.map((k) => k.name).join(", ");
  return pageMeta({
    title: `${b.name}: all projects in MMR`,
    description: `${b.name}: ${b.projects} MahaRERA-registered projects in the Mumbai Metropolitan Region (${b.active} ongoing) across ${b.members.length} legal ${b.members.length === 1 ? "entity" : "entities"}${known ? `, including ${known}` : ""}.`,
    alternates: { canonical: `/developers/${b.slug}` },
  });
}

const tab = (active: boolean) =>
  `tap inline-flex items-center rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${active ? "bg-surface text-ink ring-1 ring-line" : "text-ink-2 hover:text-ink"}`;

export default async function DeveloperPage({ params, searchParams }: Props) {
  const { slug } = await params;
  const sp = await searchParams;
  const d = await getDeveloper(slug);
  if (!d) return <BrandPage slug={slug} all={sp.all === "1"} page={pageParam(sp.page)} />;
  const all = sp.all === "1";
  // Public visitors see what the public-access policy allows (lib/access, owner decision 2026-11-24): the company
  // registry and directors are the project page's "Promoter & directors" module (m-promoter), the court and
  // insolvency records its "Legal & court records" and "Insolvency & financial" modules. Global rules apply here.
  const user = await getCurrentUser();
  const access = await accessResolver(user);
  const g = access.global;
  const showRegistry = g["m-promoter"];
  const showLegal = g["m-legal"] && g["m-insolvency"];
  const signInHref = `/login?next=${encodeURIComponent(`/developers/${slug}`)}`;
  // Company registry, directors, builder group and logo (Agents C/D/G). Never blocks the page.
  const [registry, brand] = await Promise.all([
    showRegistry ? getPromoterProfile(d.id).catch(() => null) : Promise.resolve(null),
    confirmedBrandOfPromoter(d.id).catch(() => null),
  ]);
  // Cards follow the same policy; a locked completion also drops the sort on it. Page depth and the daily card budget:
  // guardPublicList (lib/public-list).
  const raw = await guardPublicList({
    user, access, page: parseFilters({ page: sp.page ?? "1" }).page, route: "/developers",
    load: (pg) => listProjects(publicFilters(parseFilters({ developer: slug, status: all ? "" : "active", sort: "completion_asc", page: String(pg) }), access)),
  });
  const list = { ...raw, items: redactCards(raw.items, access) };
  const totalPages = list.totalPages;
  const pageHref = (n: number) => `/developers/${slug}?${all ? "all=1&" : ""}page=${n}`;

  return (
    <main className="mx-auto max-w-6xl px-4 py-6 pb-24">
      <PageHeader
        crumbs={[{ label: "Developers", href: "/developers" }, ...(brand ? [{ label: brand.name, href: `/developers/${brand.slug}` }] : []), { label: d.name }]}
        eyebrow={brand ? "Legal entity" : "Developer"}
        title={d.name}
        description={
          <p>
            Legal promoter entity as filed with MahaRERA{d.legalName !== d.name ? ` (“${d.legalName}”)` : ""}.
            {brand && <> Part of <Link href={`/developers/${brand.slug}`} className="font-semibold text-accent underline underline-offset-2 hover:text-ink">{brand.name}</Link>.</>}
            {!brand && d.groupName && <> Part of <strong className="font-semibold text-ink">{d.groupName}</strong>.</>}
            {d.districts && <> Active in {d.districts}.</>}
          </p>
        }
        actions={
          <Link href={`/?developer=${slug}${all ? "&status=" : ""}`} className={btn({ variant: "secondary" })}>
            <MapTrifold size={20} aria-hidden />
            View on map
          </Link>
        }
      />

      {brand && brand.entities > 1 && (
        <aside className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-accent/30 bg-accent-soft p-4" aria-label={`${brand.name} developer`} data-brand-callout>
          <p className="text-sm text-accent-strong">
            <strong className="font-semibold">{brand.name}</strong> builds through {brand.entities} legal entities, with{" "}
            <span className="tabular-nums">{brand.projects.toLocaleString("en-IN")}</span> projects in all.
          </p>
          <Link href={`/developers/${brand.slug}`} className={btn({ variant: "primary", size: "sm" })}>See all {brand.name} projects</Link>
        </aside>
      )}

      <div className="mt-6">
        <StatGrid
          label="Developer statistics"
          items={[
            { label: "Projects (MMR)", value: d.projects, icon: Stack },
            { label: "Ongoing", value: d.active, icon: Clock },
            { label: "Completed", value: d.completed, icon: CheckCircle },
            { label: "Lapsed / dereg.", value: d.lapsed, icon: Warning },
            { label: "Units", value: listFields(access).units ? d.units : LOCKED_LABEL, hint: "Where filed", icon: Buildings },
          ]}
        />
      </div>

      {registry && (
        <div className="mt-6">
          <PromoterRegistrySection p={registry} />
        </div>
      )}
      {!showRegistry && <LockedNote title="Company registry and directors" signInHref={signInHref} />}
      {showLegal ? <div className="mt-6"><LegalSection developerId={d.id} /></div> : <LockedNote title="Insolvency and court records" signInHref={signInHref} />}

      <Collapsible
        id="dev-projects-section"
        title={all ? "All projects" : "Ongoing projects"}
        labelledBy="dev-projects"
        className="mt-8"
        headerClassName="flex items-center gap-2"
        header={
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="dev-projects" className="text-lg font-semibold text-ink">
              {all ? "All projects" : "Ongoing projects"} <span className="font-normal tabular-nums text-ink-2">({list.total.toLocaleString("en-IN")})</span>
            </h2>
            <nav aria-label="Project status" className="inline-flex gap-1 rounded-lg bg-surface-3 p-1">
              <Link href={`/developers/${slug}`} aria-current={!all ? "page" : undefined} className={tab(!all)}>Ongoing</Link>
              <Link href={`/developers/${slug}?all=1`} aria-current={all ? "page" : undefined} className={tab(all)}>All statuses</Link>
            </nav>
          </div>
        }
      >
        {list.limited && <ListLimitNotice kind={list.limited} />}
        <div className="mt-4">
          <ProjectGrid
            items={list.items}
            empty={
              list.limited ? false : <EmptyState
                icon={Buildings}
                title={all ? "No published projects" : "No ongoing projects"}
                action={!all ? <Link href={`/developers/${slug}?all=1`} className={btn({ variant: "secondary", size: "sm" })}>Show all statuses</Link> : undefined}
              >
                {all ? "This developer has no published projects in MMR yet." : "This developer has no ongoing projects in MMR right now."}
              </EmptyState>
            }
          />
        </div>
        <Pagination
          page={list.page}
          totalPages={totalPages}
          prevHref={list.page > 1 ? pageHref(list.page - 1) : null}
          nextHref={list.page < totalPages ? pageHref(list.page + 1) : null}
        />
      </Collapsible>

      <p className="mt-8 text-xs text-ink-3">
        Registry data: AskRera analysis of MahaRERA filings (CC BY 4.0). The same group may file under several legal entities; grouping is reviewed by editors.
      </p>
    </main>
  );
}

/** A section the public-access policy locks for this viewer: its title and a sign-in link, no data. */
function LockedNote({ title, signInHref }: { title: string; signInHref: string }) {
  return (
    <section className="mt-6 rounded-lg border border-dashed border-line-strong bg-surface-2 p-4 text-sm" data-locked-section>
      <h2 className="font-display text-lg font-semibold text-ink">{title}</h2>
      <p className="mt-1 text-ink-2">Available to the Vantique team. <LockedValue signInHref={signInHref} /></p>
    </section>
  );
}

/** A developer (brand): every project of its confirmed legal entities, plus projects assigned to it by editors. */
async function BrandPage({ slug, all, page }: { slug: string; all: boolean; page: number }) {
  const b = await getBrand(slug);
  if (!b) notFound();
  const user = await getCurrentUser();
  const access = await accessResolver(user);
  const raw = await guardPublicList({ user, access, page, route: "/developers", load: (pg) => listBrandProjects(b.id, { activeOnly: !all, page: pg }) });
  const list = { ...raw, items: redactCards(raw.items, access) };
  // "Known for" unit counts add up phases: they follow the global policy for units (lib/access listFields).
  const unitsOk = listFields(access).units;
  const totalPages = list.totalPages;
  const pageHref = (n: number) => `/developers/${slug}?${all ? "all=1&" : ""}page=${n}`;

  return (
    <main className="mx-auto max-w-6xl px-4 py-6 pb-24">
      <PageHeader
        crumbs={[{ label: "Developers", href: "/developers" }, { label: b.name }]}
        eyebrow="Developer"
        title={
          <span className="flex items-center gap-3">
            {b.logo && (
              // eslint-disable-next-line @next/next/no-img-element -- approved logo from local or S3 storage (is_public + display_approved)
              <img src={optimizedSrc(b.logo, 384)} loading="lazy" alt={`${b.name} logo`} width={140} height={48} decoding="async" className="h-12 w-auto max-w-[140px] rounded-md border border-line bg-surface object-contain p-1" />
            )}
            {b.name}
          </span>
        }
        description={
          <p>
            {b.members.length > 1 ? (
              <>Builds through {b.members.length} legal entities registered with MahaRERA; all their projects are listed here.</>
            ) : (
              <>Projects registered with MahaRERA.</>
            )}
            {b.districts && <> Active in {b.districts}.</>}
          </p>
        }
        actions={
          <>
            <Link href={directoryHref("/projects", { q: b.name })} className={btn({ variant: "secondary" })}>
              <MagnifyingGlass size={18} aria-hidden /> Search these projects
            </Link>
            {b.website && /^https?:\/\//i.test(b.website) && (
              <a href={b.website} target="_blank" rel="noopener noreferrer nofollow" className={btn({ variant: "ghost" })}>
                <ArrowSquareOut size={18} aria-hidden /> Website<span className="sr-only"> (opens in a new tab)</span>
              </a>
            )}
          </>
        }
      />

      <div className="mt-6">
        <StatGrid
          label="Developer statistics"
          items={[
            { label: "Projects (MMR)", value: b.projects, icon: Stack },
            { label: "Ongoing", value: b.active, icon: Clock },
            { label: "Completed", value: b.completed, icon: CheckCircle },
            { label: "Lapsed / dereg.", value: b.lapsed, icon: Warning },
            { label: "Units", value: unitsOk ? b.units : LOCKED_LABEL, hint: "Where filed", icon: Buildings },
          ]}
        />
      </div>

      {b.knownFor.length > 0 && (
        <section aria-labelledby="known-for" className="mt-6 rounded-lg border border-line bg-surface p-4 shadow-xs">
          <h2 id="known-for" className="font-display text-lg font-semibold text-ink">Known for</h2>
          <p className="mt-0.5 text-xs text-ink-3">Largest projects by units registered with MahaRERA.</p>
          <ul className="mt-3 grid gap-2 sm:grid-cols-3">
            {b.knownFor.map((k) => (
              <li key={k.slug}>
                <Link href={`/projects/${k.slug}`} className="tap block rounded-md border border-line px-3 py-2 hover:border-line-strong hover:bg-surface-2">
                  <span className="block font-medium text-ink">{k.name}</span>
                  <span className="text-xs tabular-nums text-ink-2">
                    {!unitsOk ? "Units locked" : k.units != null ? `${k.units.toLocaleString("en-IN")} units` : "Units unavailable"}
                    {k.phases > 1 ? ` · ${k.phases} registrations` : ""}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Collapsible
        id="brand-projects-section"
        title={all ? "All projects" : "Ongoing projects"}
        labelledBy="brand-projects"
        className="mt-8"
        headerClassName="flex items-center gap-2"
        header={
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="brand-projects" className="text-lg font-semibold text-ink">
              {all ? "All projects" : "Ongoing projects"} <span className="font-normal tabular-nums text-ink-2">({list.total.toLocaleString("en-IN")})</span>
            </h2>
            <nav aria-label="Project status" className="inline-flex gap-1 rounded-lg bg-surface-3 p-1">
              <Link href={`/developers/${slug}`} aria-current={!all ? "page" : undefined} className={tab(!all)}>Ongoing</Link>
              <Link href={`/developers/${slug}?all=1`} aria-current={all ? "page" : undefined} className={tab(all)}>All statuses</Link>
            </nav>
          </div>
        }
      >
        {list.limited && <ListLimitNotice kind={list.limited} />}
        <div className="mt-4">
          <ProjectGrid
            items={list.items}
            empty={
              list.limited ? false : <EmptyState
                icon={Buildings}
                title={all ? "No published projects" : "No ongoing projects"}
                action={!all ? <Link href={`/developers/${slug}?all=1`} className={btn({ variant: "secondary", size: "sm" })}>Show all statuses</Link> : undefined}
              >
                {all ? "This developer has no published projects in MMR yet." : "This developer has no ongoing projects in MMR right now."}
              </EmptyState>
            }
          />
        </div>
        <Pagination page={list.page} totalPages={totalPages} prevHref={list.page > 1 ? pageHref(list.page - 1) : null} nextHref={list.page < totalPages ? pageHref(list.page + 1) : null} />
      </Collapsible>

      <section aria-labelledby="entities" className="mt-8">
        <h2 id="entities" className="flex items-center gap-2 text-lg font-semibold text-ink"><UsersThree size={20} aria-hidden className="text-ink-3" /> Legal entities</h2>
        <p className="mt-1 text-sm text-ink-2">The companies this developer registers its projects under, as filed with MahaRERA. Mapping is checked by our editors.</p>
        <ul className="mt-3 grid gap-2 sm:grid-cols-2">
          {b.members.map((m) => (
            <li key={m.id}>
              <Link href={`/developers/${m.slug}`} className="tap flex items-center justify-between gap-3 rounded-md border border-line bg-surface px-3 py-2 text-sm hover:border-line-strong">
                <span className="min-w-0 font-medium text-ink">{m.name}</span>
                <span className="shrink-0 text-xs tabular-nums text-ink-2">{m.projects} {m.projects === 1 ? "project" : "projects"}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <p className="mt-8 text-xs text-ink-3">
        Registry data: AskRera analysis of MahaRERA filings (CC BY 4.0). Which legal entities belong to a developer is confirmed by our editors from evidence
        such as the developer&apos;s website or brochures.
      </p>
    </main>
  );
}
