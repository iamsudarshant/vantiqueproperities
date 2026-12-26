import Link from "next/link";
import { Badge, PageHeader, Pager, SectionCard, SegmentLinks, type BadgeTone } from "@/components/admin/Page";
import { Stat, StatGrid } from "@/components/admin/Stat";
import { ArrowSquareOut, Info, ListChecks } from "@/components/icons";
import { EmptyState } from "@/components/ui";
import { hasRole } from "@/lib/auth";
import { requireRole } from "@/lib/authz";
import { FACT_KINDS, factCounts, listFacts, type FactRow } from "@/lib/enrich/facts";
import { listSites, type SiteRow } from "@/lib/enrich/sites";
import { displayName, formatInr } from "@/lib/format";
import { AddSiteForm, FactReview, LinkEntityForm, SiteActions, UnlinkEntity } from "./EnrichmentForms";
import { BulkBar, BulkProvider, RowSelect } from "@/components/admin/BulkBar";
import { JobPanel } from "@/components/admin/JobPanel";
import { TableFilters } from "@/components/admin/TableFilters";
import { filterHref, filterParams, parseFilters } from "@/lib/admin-filters";
import { bulkFactsAction } from "./actions";
import { FACT_METHODS, factFilter, factSpec } from "./filters";

export const dynamic = "force-dynamic";
export const metadata = { title: "Enrichment" };

const KIND_LABEL: Record<string, string> = {
  address: "Address", configuration: "Configuration", price: "Price", location: "Location", rera_link: "Official page",
};
const STATUSES = ["pending", "approved", "rejected"] as const;
const METHOD_LABEL: Record<string, string> = { rera_id: "RERA ID on page", name_developer: "Exact name + developer" };

function robotsBadge(s: SiteRow): { tone: BadgeTone; text: string } {
  if (s.robots_allowed == null) return { tone: "neutral", text: "robots.txt not checked" };
  return s.robots_allowed ? { tone: "verified", text: "robots.txt allows" } : { tone: "danger", text: "robots.txt disallows" };
}

function sqft(min: unknown, max: unknown) {
  if (min == null) return null;
  return `${Number(min).toLocaleString("en-IN")}${max != null ? `–${Number(max).toLocaleString("en-IN")}` : ""} sq ft carpet`;
}
function price(min: unknown, max: unknown) {
  if (min == null) return null;
  return max != null ? `${formatInr(Number(min))} – ${formatInr(Number(max))}` : formatInr(Number(min));
}

function FactValue({ f }: { f: FactRow }) {
  const v = f.value;
  switch (f.kind) {
    case "address":
      return <span>{String(v.address)}</span>;
    case "configuration":
      return <span>{[String(v.label), sqft(v.carpetSqftMin, v.carpetSqftMax), price(v.priceMinInr, v.priceMaxInr)].filter(Boolean).join(" · ")}</span>;
    case "price":
      return <span className="tabular-nums">{price(v.priceMinInr, v.priceMaxInr)}</span>;
    case "location":
      return <span className="tabular-nums">{Number(v.lat).toFixed(6)}, {Number(v.lng).toFixed(6)}</span>;
    case "rera_link":
      return <span>This page is the official page for {String(v.reraId)}</span>;
  }
}

function lastCrawl(s: SiteRow): string | null {
  if (!s.last_crawl_json || !s.last_crawled_at) return null;
  const j = JSON.parse(s.last_crawl_json) as { pagesFetched?: number; pagesMatched?: number; candidatesNew?: number; stoppedBy?: string };
  return `Last crawl ${s.last_crawled_at} UTC: ${j.pagesFetched ?? 0} page(s), ${j.pagesMatched ?? 0} matched, ${j.candidatesNew ?? 0} new fact(s)`;
}

export default async function EnrichmentPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireRole("editor");
  const isAdmin = hasRole(user, "admin");
  const sp = await searchParams;
  const allSites = await listSites();
  const f = parseFilters(sp, factSpec(allSites.map((s) => s.id)));
  const ff = factFilter(f);
  const status = ff.status;
  const kind = ff.kind;
  const page = f.page;
  // Site table filters (in memory; a handful of rows): enabled/disabled and robots.txt state.
  const siteStatus = sp.sstatus === "approved" || sp.sstatus === "disabled" ? sp.sstatus : null;
  const robots = sp.robots === "allowed" || sp.robots === "disallowed" || sp.robots === "unchecked" ? sp.robots : null;
  const sites = allSites.filter((s) =>
    (!siteStatus || s.status === siteStatus) &&
    (!robots || (robots === "unchecked" ? s.robots_allowed == null : robots === "allowed" ? !!s.robots_allowed && s.robots_allowed != null : s.robots_allowed != null && !s.robots_allowed)));

  const [counts, facts] = await Promise.all([factCounts(), listFacts({ ...ff, page })]);
  const siteKeep: Record<string, string> = {};
  if (siteStatus) siteKeep.sstatus = siteStatus;
  if (robots) siteKeep.robots = robots;
  const qs = (o: Record<string, string | number | null>) => filterHref("/admin/enrichment", f, { ...(o.status === "pending" ? { status: null } : {}), ...o }, siteKeep);
  const pages = Math.ceil(facts.total / 50);
  const filter = filterParams(f);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Enrichment"
        description="Facts read from developers' OFFICIAL websites (only where robots.txt allows), waiting for review. Nothing here is public until an editor approves it; approved values are labelled indicative and cite the page they came from. Listing portals are never used."
      />

      <StatGrid cols={4}>
        <Stat label="Official sites" value={allSites.length} hint={`${allSites.filter((s) => s.status === "approved").length} enabled`} />
        <Stat label="Facts pending" value={counts.pending ?? 0} tone="indicative" icon={ListChecks} />
        <Stat label="Approved" value={counts.approved ?? 0} />
        <Stat label="Rejected" value={counts.rejected ?? 0} />
      </StatGrid>

      <SectionCard
        title="Official developer websites"
        description="Each site is checked against its robots.txt before every crawl. Crawls are slow on purpose (at least 5 s between pages, at most 30 pages; 10 from this page)."
      >
        <TableFilters
          label="Filter sites"
          values={siteKeep}
          keep={filterParams(f)}
          resultLabel={`${sites.length} of ${allSites.length} site(s)`}
          fields={[
            { kind: "select", name: "sstatus", label: "Site status", allLabel: "All sites", options: [{ value: "approved", label: "Enabled" }, { value: "disabled", label: "Disabled" }] },
            { kind: "select", name: "robots", label: "robots.txt", allLabel: "Any", options: [{ value: "allowed", label: "Allows" }, { value: "disallowed", label: "Disallows" }, { value: "unchecked", label: "Not checked" }] },
          ]}
        />
        {sites.length === 0 ? (
          <EmptyState icon={Info} title={allSites.length ? "No sites match" : "No official sites yet"}>
            {allSites.length ? "Change the site filters." : isAdmin ? "Add a developer's official website below, with evidence that it is theirs." : "An admin adds official developer websites."}
          </EmptyState>
        ) : (
          <ul className="divide-y divide-line">
            {sites.map((s) => {
              const rb = robotsBadge(s);
              const crawl = lastCrawl(s);
              return (
                <li key={s.id} className="space-y-3 py-4 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <p className="flex flex-wrap items-center gap-2 font-semibold text-ink">
                        {s.label}
                        <Badge tone={s.status === "approved" ? "accent" : "neutral"}>{s.status === "approved" ? "Enabled" : "Disabled"}</Badge>
                        <Badge tone={rb.tone} title={s.robots_note ?? undefined}>{rb.text}</Badge>
                        {s.pending_facts > 0 && <Badge tone="indicative">{s.pending_facts} pending</Badge>}
                      </p>
                      <a href={s.url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-sm text-accent underline wrap-anywhere">
                        {s.url}<ArrowSquareOut size={14} aria-hidden />
                      </a>
                      <p className="text-xs text-ink-2"><span className="font-medium">Evidence:</span> {s.official_evidence}</p>
                      {s.robots_note && <p className="text-xs text-ink-3">{s.robots_note}{s.robots_checked_at ? ` (checked ${s.robots_checked_at} UTC)` : ""}</p>}
                      {crawl && <p className="text-xs text-ink-3">{crawl}</p>}
                      <p className="text-xs text-ink-3">Added by {s.added_by_email ?? "unknown"} on {s.created_at.slice(0, 10)}</p>
                    </div>
                    <SiteActions siteId={s.id} status={s.status} isAdmin={isAdmin} label={s.label} />
                  </div>
                  <div className="rounded-md bg-surface-2 p-3 text-sm">
                    <p className="text-xs font-semibold uppercase tracking-wide text-ink-2">Promoter entities (for name matching)</p>
                    {s.entities.length === 0 ? (
                      <p className="mt-1 text-xs text-ink-3">None linked: only pages showing a registered RERA ID can be matched.</p>
                    ) : (
                      <ul className="mt-1 space-y-1">
                        {s.entities.map((e) => (
                          <li key={e.id} className="flex flex-wrap items-center gap-2">
                            <span className="text-ink">{displayName(e.legal_name)}</span>
                            {isAdmin && <UnlinkEntity siteId={s.id} developerId={e.id} name={displayName(e.legal_name)} />}
                          </li>
                        ))}
                      </ul>
                    )}
                    {isAdmin && <div className="mt-2"><LinkEntityForm siteId={s.id} /></div>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </SectionCard>

      <JobPanel
        kinds={["enrich.sites"]}
        user={user}
        title="Crawl all sites"
        description="Runs npm run enrich:sites for every enabled site in the background (robots.txt honoured, ≥ 5 s between pages, ≤ 30 pages per site). New facts land in the review queue below."
      />

      {isAdmin && (
        <SectionCard title="Add an official website" description="Admins only. Never add listing portals (99acres, Housing, MagicBricks, NoBroker…), search engines or social networks.">
          <AddSiteForm />
        </SectionCard>
      )}

      <SectionCard
        title="Fact review"
        description="A page is matched to a project only by a RERA ID it shows (that exists in the registry) or by its exact name for the same developer. Check the excerpt and the source page before approving. Verified values are never replaced."
      >
        <div className="flex flex-wrap gap-3">
          <SegmentLinks label="Status" items={STATUSES.map((s) => ({ href: qs({ status: s, page: 1 }), label: s[0].toUpperCase() + s.slice(1), active: s === status, count: counts[s] ?? 0 }))} />
          <SegmentLinks
            label="Kind"
            items={[{ href: qs({ kind: null, page: 1 }), label: "All", active: !kind }, ...FACT_KINDS.map((k) => ({ href: qs({ kind: k, page: 1 }), label: KIND_LABEL[k], active: k === kind }))]}
          />
        </div>
        <TableFilters
          label="Filter facts"
          values={filter}
          keep={siteKeep}
          resultLabel={`${facts.total.toLocaleString("en-IN")} ${status} fact(s) match`}
          fields={[
            { kind: "search", label: "Search", placeholder: "Project, RERA ID, excerpt, URL" },
            { kind: "select", name: "site", label: "Site", allLabel: "All sites", options: allSites.map((s) => ({ value: String(s.id), label: s.label })) },
            { kind: "select", name: "method", label: "Matched by", allLabel: "Any", options: FACT_METHODS.map((m) => ({ value: m, label: METHOD_LABEL[m] })) },
            { kind: "dates", label: "Retrieved" },
            { kind: "sort", options: [{ value: "default", label: "Project, kind" }, { value: "project", label: "Project name" }, { value: "retrieved", label: "Retrieved" }] },
          ]}
        />
        <BulkProvider pageIds={status === "pending" ? facts.rows.map((r) => r.id) : []}>
        {status === "pending" && <BulkBar
          action={bulkFactsAction}
          noun="pending facts"
          total={facts.total}
          filter={{ ...filter, status: "pending" }}
          decisions={[
            { decision: "approve", label: "Approve", past: "Approved", variant: "primary", allowAll: true,
              irreversible: "Approved values are published as indicative with their source page. Verified values are never replaced; such items fail and are reported." },
            { decision: "reject", label: "Reject", past: "Rejected", variant: "danger", allowAll: true, note: "optional", noteLabel: "Rejection note" },
          ]}
        />}
        {facts.rows.length === 0 ? (
          <EmptyState icon={ListChecks} title={`No ${status} facts`}>
            {status === "pending" ? "Crawl an official site to find facts to review." : "Nothing here yet."}
          </EmptyState>
        ) : (
          <ul className="space-y-3">
            {facts.rows.map((f) => (
              <li key={f.id} className="rounded-lg border border-line bg-surface p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 items-start gap-1">
                  {f.status === "pending" && <span className="-ml-2 -mt-2"><RowSelect id={f.id} label={`${KIND_LABEL[f.kind]} for ${displayName(f.projectName)}`} /></span>}
                  <div className="min-w-0 space-y-1">
                    <p className="flex flex-wrap items-center gap-2">
                      <Badge tone="info">{KIND_LABEL[f.kind]}</Badge>
                      <Link href={`/admin/projects/${f.projectId}`} className="font-semibold text-ink underline decoration-line-strong underline-offset-2 hover:text-accent">
                        {displayName(f.projectName)}
                      </Link>
                      <span className="text-xs text-ink-3">
                        matched by {f.matchMethod === "rera_id" ? `RERA ID ${f.matchedReraId ?? ""}` : "exact name + developer"}
                      </span>
                    </p>
                    <p className="text-sm text-ink"><FactValue f={f} /></p>
                  </div>
                  </div>
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-indicative">indicative</span>
                </div>
                <blockquote className="mt-2 border-l-2 border-line-strong pl-3 text-xs text-ink-2 wrap-anywhere">
                  <span className="sr-only">Evidence excerpt: </span>{f.evidence}
                </blockquote>
                <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-3">
                  <a href={f.sourceUrl} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-accent underline wrap-anywhere">
                    Source page<ArrowSquareOut size={14} aria-hidden />
                  </a>
                  <span>{f.siteLabel ?? "site removed"}</span>
                  <span>Retrieved {f.retrievedAt} UTC</span>
                  {f.reviewedAt && <span>Reviewed by {f.reviewer ?? "unknown"} on {f.reviewedAt} UTC{f.reviewNote ? `: ${f.reviewNote}` : ""}</span>}
                </p>
                {f.status === "pending" && <div className="mt-3 border-t border-line pt-3"><FactReview factId={f.id} projectName={displayName(f.projectName)} /></div>}
              </li>
            ))}
          </ul>
        )}
        </BulkProvider>
        <Pager prev={page > 1 ? qs({ page: page - 1 }) : null} next={page < pages ? qs({ page: page + 1 }) : null} />
      </SectionCard>
    </div>
  );
}
