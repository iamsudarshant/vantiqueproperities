import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowSquareOut, Buildings, CalendarBlank, CheckCircle, Clock, Handshake, HardHat, MapPin, Stack, UsersThree } from "@/components/icons";
import { PageHeader } from "@/components/project/PageHeader";
import { ListLimitNotice } from "@/components/project/ListLimitNotice";
import { Pagination } from "@/components/project/Pagination";
import { StatGrid } from "@/components/project/StatCard";
import { btn, EmptyState, StatusChip } from "@/components/ui";
import { accessResolver, listFields, LOCKED_LABEL, redactCards } from "@/lib/access";
import { getCurrentUser } from "@/lib/auth";
import { BUILDER_TABS, getBuilder, listBuilderProjects, type BuilderProject, type BuilderTab } from "@/lib/builders";
import { formatMonthYear } from "@/lib/format";
import { pageParam } from "@/lib/paging";
import { guardPublicList } from "@/lib/public-list";
import { pageMeta } from "@/lib/seo/page-meta";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ tab?: string; page?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const b = await getBuilder((await params).slug);
  if (!b) return { title: "Builder not found", robots: { index: false } };
  return pageMeta({
    title: `${b.name}: ongoing and completed projects`,
    description: `${b.name}: ${b.projects} MahaRERA-registered projects in the Mumbai Metropolitan Region shown on its website (${b.ongoing} ongoing, ${b.completed} completed)${b.partnerships ? `, including ${b.partnerships} joint developments` : ""}.`,
    alternates: { canonical: `/builders/${b.slug}` },
  });
}

const tabCls = (active: boolean) =>
  `tap inline-flex items-center rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${active ? "bg-surface text-ink ring-1 ring-line" : "text-ink-2 hover:text-ink"}`;
const TAB_LABEL: Record<BuilderTab, string> = { ongoing: "Ongoing", completed: "Completed", all: "All" };
const SITE_STATUS_LABEL: Record<string, string> = { ongoing: "Ongoing", completed: "Completed", upcoming: "Upcoming" };

export default async function BuilderPage({ params, searchParams }: Props) {
  const { slug } = await params;
  const sp = await searchParams;
  const b = await getBuilder(slug);
  if (!b) notFound();
  const tab: BuilderTab = (BUILDER_TABS as readonly string[]).includes(sp.tab ?? "") ? (sp.tab as BuilderTab) : b.ongoing > 0 ? "ongoing" : "all";
  const user = await getCurrentUser();
  const access = await accessResolver(user);
  // Page depth and the daily card budget for public visitors (lib/public-list).
  const raw = await guardPublicList({ user, access, page: pageParam(sp.page), route: "/builders", load: (pg) => listBuilderProjects(b.id, tab, pg) });
  // Public visitors: cards follow the public-access policy (lib/access); the unit total follows its global rule.
  const cards = redactCards(raw.items.map((i) => i.card), access);
  const list = { ...raw, items: raw.items.map((i, n) => ({ ...i, card: cards[n] })) };
  const totalPages = list.totalPages;
  const tabHref = (t: BuilderTab, page?: number) => `/builders/${slug}?tab=${t}${page && page > 1 ? `&page=${page}` : ""}`;
  const host = b.website.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");

  return (
    <main className="mx-auto max-w-6xl px-4 py-6 pb-24">
      <PageHeader
        crumbs={[{ label: "Builders", href: "/builders" }, { label: b.name }]}
        eyebrow="Builder"
        title={b.name}
        description={
          <p>
            Projects shown on {host}, matched to MahaRERA registrations.
            {b.differentPromoter > 0 && <> {b.differentPromoter} of them are registered with MahaRERA by a partner or project company, named on each card.</>}
            {b.developer && <> Also see the MahaRERA developer profile <Link href={`/developers/${b.developer.slug}`} className="font-semibold text-accent underline underline-offset-2 hover:text-ink">{b.developer.name}</Link>.</>}
          </p>
        }
        actions={
          /^https?:\/\//i.test(b.website) ? (
            <a href={b.website} target="_blank" rel="noopener noreferrer nofollow" className={btn({ variant: "secondary" })}>
              <ArrowSquareOut size={18} aria-hidden /> Builder website<span className="sr-only"> (opens in a new tab)</span>
            </a>
          ) : undefined
        }
      />

      <div className="mt-6">
        <StatGrid
          label="Builder statistics"
          items={[
            { label: "Projects (MMR)", value: b.projects, icon: Stack },
            { label: "Ongoing", value: b.ongoing, icon: Clock },
            { label: "Completed", value: b.completed, icon: CheckCircle },
            { label: "Joint developments", value: b.partnerships, hint: "Also shown by another builder", icon: Handshake },
            { label: "Units", value: listFields(access).units ? b.units : LOCKED_LABEL, hint: "Where filed", icon: Buildings },
          ]}
        />
      </div>

      {b.partners.length > 0 && (
        <section aria-labelledby="partners" className="mt-6 rounded-lg border border-line bg-surface p-4 shadow-xs">
          <h2 id="partners" className="flex items-center gap-2 font-display text-lg font-semibold text-ink"><UsersThree size={20} aria-hidden className="text-ink-3" /> Partner builders</h2>
          <p className="mt-0.5 text-xs text-ink-3">Builders whose websites show some of the same projects: a partnership or partial development.</p>
          <ul className="mt-3 flex flex-wrap gap-2">
            {b.partners.map((p) => (
              <li key={p.slug}>
                <Link href={`/builders/${p.slug}`} className="tap inline-flex items-center gap-2 rounded-md border border-line px-3 py-1.5 text-sm hover:border-line-strong hover:bg-surface-2">
                  <span className="font-medium text-ink">{p.name}</span>
                  <span className="text-xs tabular-nums text-ink-2">{p.shared} shared</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="builder-projects" className="mt-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="builder-projects" className="text-lg font-semibold text-ink">
            {TAB_LABEL[tab]} projects <span className="font-normal tabular-nums text-ink-2">({list.total.toLocaleString("en-IN")})</span>
          </h2>
          <nav aria-label="Project status" className="inline-flex gap-1 rounded-lg bg-surface-3 p-1">
            {BUILDER_TABS.map((t) => (
              <Link key={t} href={tabHref(t)} aria-current={tab === t ? "page" : undefined} className={tabCls(tab === t)}>{TAB_LABEL[t]}</Link>
            ))}
          </nav>
        </div>
        {list.limited && <ListLimitNotice kind={list.limited} />}
        <div className="mt-4">
          {list.limited ? null : list.items.length === 0 ? (
            <EmptyState icon={HardHat} title={`No ${TAB_LABEL[tab].toLowerCase()} projects`} action={tab !== "all" ? <Link href={tabHref("all")} className={btn({ variant: "secondary", size: "sm" })}>Show all projects</Link> : undefined}>
              This builder&apos;s website shows no {tab === "all" ? "" : `${TAB_LABEL[tab].toLowerCase()} `}projects that we could match to MahaRERA.
            </EmptyState>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {list.items.map((item) => <BuilderProjectCard key={item.card.id} item={item} />)}
            </ul>
          )}
        </div>
        <Pagination page={list.page} totalPages={totalPages} prevHref={list.page > 1 ? tabHref(tab, list.page - 1) : null} nextHref={list.page < totalPages ? tabHref(tab, list.page + 1) : null} />
      </section>

      <p className="mt-8 text-xs text-ink-3">
        Source: {host}, checked {formatMonthYear(b.checkedAt)}. “Ongoing” and “Completed” follow the builder&apos;s own website where it says so, otherwise the
        MahaRERA status. Registry data: AskRera analysis of MahaRERA filings (CC BY 4.0).
      </p>
    </main>
  );
}

function BuilderProjectCard({ item }: { item: BuilderProject }) {
  const p = item.card;
  const area = [p.taluka, p.district].filter(Boolean).join(", ");
  return (
    <li className="relative flex flex-col rounded-lg border border-line bg-surface p-4 transition-shadow duration-150 focus-within:shadow-sm hover:shadow-sm">
      <div className="flex items-start justify-between gap-2">
        <h3 className="min-w-0 text-base font-semibold leading-snug text-ink">
          <Link href={`/projects/${p.slug}`} className="rounded-sm after:absolute after:inset-0 after:rounded-lg after:content-[''] hover:underline">{p.name}</Link>
        </h3>
        <StatusChip status={p.status} />
      </div>
      <p className="mt-1 text-sm text-ink-2">
        {item.relation === "different_promoter" ? <>MahaRERA promoter: {item.promoter ?? "unavailable"}</> : <>{item.promoter ?? "Promoter unavailable"}</>}
      </p>
      <dl className="mb-3 mt-3 grid gap-1.5 text-sm text-ink-2">
        <div className="flex items-center gap-2">
          <dt className="flex shrink-0 items-center"><MapPin size={16} className="text-ink-3" aria-hidden /><span className="sr-only">Area</span></dt>
          <dd className="min-w-0 truncate">{area || "Area unavailable"}</dd>
        </div>
        <div className="flex items-center gap-2">
          <dt className="flex shrink-0 items-center"><CalendarBlank size={16} className="text-ink-3" aria-hidden /><span className="sr-only">Completion</span></dt>
          <dd className="tabular-nums">Completion {formatMonthYear(p.completion)}</dd>
        </div>
      </dl>
      {item.partners.length > 0 && (
        <p className="relative z-10 mb-3 flex flex-wrap items-center gap-1.5 rounded-md bg-accent-soft px-2 py-1.5 text-xs text-accent-strong">
          <Handshake size={16} aria-hidden /> Joint development with{" "}
          {item.partners.map((o, i) => (
            <span key={o.slug}>{i > 0 && ", "}<Link href={`/builders/${o.slug}`} className="font-semibold underline underline-offset-2 hover:text-ink">{o.name}</Link></span>
          ))}
        </p>
      )}
      <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3 text-xs">
        <span className="font-mono text-ink-2">{item.reraIds.split(", ")[0]}{item.reraIds.includes(", ") ? ` +${item.reraIds.split(", ").length - 1}` : ""}</span>
        <span className="text-ink-3">{item.siteStatus ? `Builder site: ${SITE_STATUS_LABEL[item.siteStatus]}` : "Listed on builder site"}</span>
      </div>
    </li>
  );
}
