import Link from "next/link";
import { Badge, PageHeader, Pager, SectionCard, SegmentLinks, capitalize, tableCls, tableWrapCls, tbodyCls, tdCls, thCls, type BadgeTone } from "@/components/admin/Page";
import { Stat, StatGrid } from "@/components/admin/Stat";
import { ArrowSquareOut, Buildings, ImageSquare, Images, Info, ListChecks, Star } from "@/components/icons";
import { EmptyState } from "@/components/ui";
import {
  ASSET_TYPES, REVIEW_STATUSES, assetCounts, assetDevelopers, developerLogos, listAssets, recentFetchLog, type AssetRow, type AssetType, type ReviewStatus,
} from "@/lib/assets/admin";
import { requireRole } from "@/lib/authz";
import { listSites } from "@/lib/enrich/sites";
import { displayName } from "@/lib/format";
import { ApproveForm, AssetActions, LogoRunButton, TypeForm } from "./AssetForms";
import { BulkBar, BulkProvider, RowSelect } from "@/components/admin/BulkBar";
import { JobPanel } from "@/components/admin/JobPanel";
import { TableFilters } from "@/components/admin/TableFilters";
import { filterHref, filterParams, parseFilters } from "@/lib/admin-filters";
import { bulkAssetsAction } from "./actions";
import { assetFilter, assetSpec } from "./filters";

export const dynamic = "force-dynamic";
export const metadata = { title: "Assets" };

const PAGE_SIZE = 36;

const TYPE_LABEL: Record<AssetType, string> = {
  logo: "Logo", elevation: "Elevation", amenity: "Amenity", floor_plan: "Floor plan", layout_plan: "Layout plan", brochure: "Brochure",
  site_photo: "Site photo", location_map: "Location map", other: "Other",
};
const RIGHTS: Record<string, { tone: BadgeTone; label: string }> = {
  official_regulatory: { tone: "verified", label: "MahaRERA (official)" },
  official_builder: { tone: "accent", label: "Builder website" },
  third_party_reference_only: { tone: "danger", label: "Third party: reference only" },
};
const STATUS: Record<ReviewStatus, { tone: BadgeTone; label: string }> = {
  pending: { tone: "indicative", label: "Pending review" },
  approved: { tone: "verified", label: "Approved" },
  rejected: { tone: "neutral", label: "Rejected" },
};
const DECISION_LABEL: Record<string, string> = {
  stored: "Stored", duplicate: "Duplicate", skipped_small: "Too small", skipped_people: "People", skipped_stock: "Stock photo",
  skipped_icon: "Icon / UI", skipped_type: "Wrong type", skipped_robots: "robots.txt", policy_excluded: "Policy excluded", failed: "Failed",
  not_found: "Not found", not_chosen: "Not chosen",
};

function AssetCard({ a }: { a: AssetRow }) {
  const rights = RIGHTS[a.rights] ?? { tone: "neutral" as const, label: capitalize(a.rights) };
  const st = STATUS[a.reviewStatus];
  const approvable = a.rights === "official_builder" || a.rights === "official_regulatory";
  const typeOptions = (a.kind === "logo" ? (["logo"] as AssetType[]) : ASSET_TYPES.filter((t) => t !== "logo")).map((t) => ({ value: t, label: TYPE_LABEL[t] }));
  const alt = `${a.assetType ? TYPE_LABEL[a.assetType] : "Asset"} #${a.id}${a.projects[0] ? ` for ${displayName(a.projects[0].name)}` : a.developerName ? ` of ${displayName(a.developerName)}` : ""}`;
  return (
    <li className="flex flex-col overflow-hidden rounded-lg border border-line bg-surface">
      <div className={`relative flex aspect-[4/3] items-center justify-center ${a.kind === "logo" ? "bg-[repeating-conic-gradient(var(--surface-3)_0_25%,var(--surface)_0_50%)] bg-[length:16px_16px]" : "bg-surface-3"}`}>
        {a.url && a.mime?.startsWith("image/") ? (
          // Admin-only preview of a not-yet-public file; next/image is not used for unreviewed assets.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={a.url} alt={alt} loading="lazy" className={`h-full w-full ${a.kind === "logo" ? "object-contain p-4" : "object-cover"}`} />
        ) : (
          <ImageSquare size={24} aria-hidden className="text-ink-3" />
        )}
        {a.isPrimary && (
          <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-navy px-2 py-0.5 text-xs font-semibold text-on-accent">
            <Star size={14} weight="fill" aria-hidden />Primary
          </span>
        )}
      </div>
      <div className="flex flex-1 flex-col gap-3 p-3">
        <div className="space-y-1.5">
          <p className="flex flex-wrap items-center gap-1.5">
            {a.reviewStatus === "pending" && <span className="-my-2 -ml-2"><RowSelect id={a.id} label={alt} /></span>}
            <span className="text-sm font-semibold text-ink">#{a.id} {a.assetType ? TYPE_LABEL[a.assetType] : capitalize(a.kind)}</span>
            <Badge tone={st.tone}>{st.label}</Badge>
          </p>
          <p className="flex flex-wrap gap-1.5">
            <Badge tone={rights.tone}>{rights.label}</Badge>
            <Badge tone={a.isPublic ? "verified" : "neutral"} title={a.isPublic ? "Displayed publicly where linked" : "Not displayed publicly"}>{a.isPublic ? "Public" : "Not public"}</Badge>
            {a.isDeveloperLogo && <Badge tone="info">Developer logo</Badge>}
          </p>
          <p className="text-xs text-ink-2 tabular-nums">
            {a.width && a.height ? `${a.width}×${a.height} px` : "Size unknown"}{a.mime ? ` · ${a.mime.replace("image/", "").toUpperCase()}` : ""}
            {a.phash ? <span className="text-ink-3"> · phash {a.phash}</span> : null}
          </p>
          {a.developerName && <p className="wrap-anywhere text-xs text-ink-2"><span className="font-medium">Promoter:</span> {displayName(a.developerName)}</p>}
          {a.projects.length > 0 && (
            <p className="wrap-anywhere text-xs text-ink-2">
              <span className="font-medium">Project:</span>{" "}
              {a.projects.slice(0, 3).map((p, i) => (
                <span key={p.id}>
                  {i > 0 && ", "}
                  <Link href={`/admin/projects/${p.id}`} className="text-accent underline">{displayName(p.name)}</Link>
                </span>
              ))}
              {a.projects.length > 3 && ` +${a.projects.length - 3}`}
            </p>
          )}
          <p className="wrap-anywhere text-xs text-ink-3">{a.sourceName ?? a.rightsHolder ?? "Source not recorded"}{a.fetchedAt ? ` · fetched ${a.fetchedAt} UTC` : ""}</p>
          <p className="flex flex-wrap gap-x-3 text-xs">
            {a.sourceUrl && <a href={a.sourceUrl} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-accent underline">Original<ArrowSquareOut size={14} aria-hidden /></a>}
            {a.sourcePageUrl && <a href={a.sourcePageUrl} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-accent underline">Source page<ArrowSquareOut size={14} aria-hidden /></a>}
          </p>
          {a.reviewedAt && (
            <p className="wrap-anywhere text-xs text-ink-3">Reviewed by {a.reviewer ?? "unknown"} on {a.reviewedAt} UTC{a.reviewNote ? `: ${a.reviewNote}` : ""}</p>
          )}
        </div>
        <div className="mt-auto space-y-3 border-t border-line pt-3">
          {approvable && !a.displayApproved && a.reviewStatus !== "rejected" && <ApproveForm assetId={a.id} sourceLabel={a.rightsHolder ?? "the source"} />}
          {!approvable && <p className="text-xs text-ink-3">Display approval is only possible for MahaRERA or builder-website assets.</p>}
          <TypeForm assetId={a.id} current={a.assetType} options={typeOptions} />
          <AssetActions assetId={a.id} reviewStatus={a.reviewStatus} canPrimary={a.assetType === "elevation" && a.projects.length > 0} isPrimary={a.isPrimary} />
        </div>
      </div>
    </li>
  );
}

export default async function AssetsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireRole("editor");
  const devs = await assetDevelopers();
  const f = parseFilters(await searchParams, assetSpec(devs.map((d) => d.id)));
  const af = assetFilter(f);
  const { status } = af;
  const page = f.page;

  const [counts, assets, logos, log, sites] = await Promise.all([
    assetCounts(), listAssets({ ...af, page, size: PAGE_SIZE }), developerLogos(), recentFetchLog(40), listSites(),
  ]);
  const approvedSites = sites.filter((s) => s.status === "approved");
  const qs = (o: Record<string, string | number | null>) => filterHref("/admin/assets", f, { ...(o.status === "pending" ? { status: null } : {}), ...o });
  const filter = filterParams(f);
  const pages = Math.ceil(assets.total / PAGE_SIZE);
  const coverage = logos.companyPromoters ? Math.round((logos.companyWithLogo / logos.companyPromoters) * 1000) / 10 : 0;
  const skippedTotal = Object.entries(log.counts).filter(([k]) => k !== "stored").reduce((a, [, n]) => a + n, 0);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Assets"
        description="Logos and project images from MahaRERA filings and developers' OFFICIAL websites (robots.txt honoured). Nothing here is shown publicly until an editor approves it for display with a note on the permission or terms. Listing-portal images are never fetched; watermarks are never removed."
      />

      <StatGrid cols={4}>
        <Stat label="Pending review" value={counts.pending ?? 0} tone="indicative" icon={ListChecks} />
        <Stat label="Approved for display" value={counts.approved ?? 0} />
        <Stat label="Company logos" value={`${coverage}%`} hint={`${logos.companyWithLogo.toLocaleString("en-IN")} of ${logos.companyPromoters.toLocaleString("en-IN")} company promoters (target 50%)`} icon={Buildings} />
        <Stat label="Skipped / not stored" value={skippedTotal} hint="People, stock, tiny, robots.txt, duplicates…" />
      </StatGrid>

      <SectionCard title="Review" description="Approve for display only when written permission exists or the source's terms allow republishing. Set one primary elevation per project.">
        <div className="flex flex-wrap items-end gap-3">
          <SegmentLinks
            label="Review status"
            items={[...REVIEW_STATUSES, "all" as const].map((s) => ({ href: qs({ status: s, page: 1 }), label: s === "all" ? "All" : STATUS[s].label, active: s === status, count: counts[s] ?? 0 }))}
          />
        </div>
        <TableFilters
          label="Filter assets"
          values={filter}
          resultLabel={`${assets.total.toLocaleString("en-IN")} asset(s) match`}
          fields={[
            { kind: "search", label: "Search", placeholder: "#id, promoter, project, source" },
            { kind: "select", name: "type", label: "Type", allLabel: "All types", options: ASSET_TYPES.map((t) => ({ value: t, label: TYPE_LABEL[t] })) },
            { kind: "select", name: "rights", label: "Rights", allLabel: "Any", options: Object.entries(RIGHTS).map(([value, r]) => ({ value, label: r.label })) },
            { kind: "select", name: "developer", label: "Promoter", allLabel: "All promoters", options: devs.map((d) => ({ value: String(d.id), label: displayName(d.name) })) },
            { kind: "dates", label: "Fetched" },
            { kind: "sort", options: [{ value: "id", label: "Asset id" }] },
          ]}
        />
        <BulkProvider pageIds={assets.rows.filter((a) => a.reviewStatus === "pending").map((a) => a.id)}>
        {status === "pending" && (
          <BulkBar
            action={bulkAssetsAction}
            noun="pending assets"
            total={assets.total}
            filter={filter}
            decisions={[
              {
                decision: "approve", label: "Approve for display", past: "Approved", variant: "primary", allowAll: true,
                note: "required", noteMin: 10, noteLabel: "Permission or terms (saved on every asset)",
                attest: "I confirm that permission or the source's terms allow republishing every one of these images. They become public wherever they are linked.",
                warning: "Only MahaRERA or builder-website assets can be approved; third-party ones fail and are reported.",
                irreversible: "Approved images become public. Undo means resetting each asset individually.",
              },
              { decision: "reject", label: "Reject", past: "Rejected", variant: "danger", allowAll: true, note: "optional", noteLabel: "Rejection note",
                irreversible: "Rejected assets are never displayed and are removed as developer logos." },
            ]}
          />
        )}
        {assets.rows.length === 0 ? (
          <EmptyState icon={Images} title={status === "pending" ? "Nothing to review" : "No assets match"}>
            {status === "pending"
              ? "Run npm run assets:logos and npm run assets:project-images after official sites are approved in Enrichment."
              : "Try another status, type or promoter."}
          </EmptyState>
        ) : (
          <>
            <p className="text-sm text-ink-2 tabular-nums">{assets.total.toLocaleString("en-IN")} asset(s)</p>
            <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {assets.rows.map((a) => <AssetCard key={a.id} a={a} />)}
            </ul>
            <Pager prev={page > 1 ? qs({ page: page - 1 }) : null} next={page < pages ? qs({ page: page + 1 }) : null} />
          </>
        )}
        </BulkProvider>
      </SectionCard>

      <JobPanel
        kinds={["assets.logos", "assets.project_images"]}
        user={user}
        title="Fetch assets"
        description="npm run assets:logos and assets:project-images in the background, for approved official sites only (robots.txt for every page and image, ≥ 5 s per host). Everything fetched waits here for review."
      />

      <SectionCard
        title="Logos per developer"
        description="One logo per promoter or group, from the official site's header, JSON-LD, apple-touch-icon, favicon or og:image (SVG, then PNG ≥ 200 px preferred). When nothing official is found the logo stays empty; a similarly named company's logo is never used."
      >
        {approvedSites.length === 0 ? (
          <EmptyState icon={Info} title="No approved official sites">
            Logos are only fetched from developer websites approved in <Link href="/admin/enrichment" className="text-accent underline">Enrichment</Link>.
          </EmptyState>
        ) : (
          <ul className="divide-y divide-line">
            {approvedSites.map((s) => {
              const rows = logos.rows.filter((r) => r.siteId === s.id);
              return (
                <li key={s.id} className="space-y-3 py-4 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-ink">{s.label}</p>
                      <a href={s.url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-sm text-accent underline wrap-anywhere">
                        {s.url}<ArrowSquareOut size={14} aria-hidden />
                      </a>
                    </div>
                    <LogoRunButton siteId={s.id} label={s.label} />
                  </div>
                  {rows.length === 0 ? (
                    <p className="text-xs text-ink-3">No promoter entity linked: a logo can be stored but not assigned. Link entities in Enrichment.</p>
                  ) : (
                    <div className={tableWrapCls}>
                      <table className={tableCls}>
                        <thead>
                          <tr><th className={thCls} scope="col">Promoter</th><th className={thCls} scope="col">Logo</th><th className={thCls} scope="col">Last run</th></tr>
                        </thead>
                        <tbody className={tbodyCls}>
                          {rows.map((r) => (
                            <tr key={r.developerId}>
                              <td className={tdCls}>{displayName(r.name)}</td>
                              <td className={tdCls}>
                                {r.logo ? (
                                  <div className="flex items-center gap-3">
                                    {r.logo.url && (
                                      // eslint-disable-next-line @next/next/no-img-element
                                      <img src={r.logo.url} alt={`Logo candidate for ${displayName(r.name)}`} className="h-10 w-24 rounded border border-line bg-surface object-contain p-1" />
                                    )}
                                    <span className="space-x-1.5">
                                      <Badge tone={r.logo.displayApproved ? "verified" : "indicative"}>{r.logo.displayApproved ? "Approved" : capitalize(r.logo.reviewStatus)}</Badge>
                                      <Link href={qs({ status: "all", type: "logo", developer: r.developerId, page: 1 })} className="text-xs text-accent underline">#{r.logo.id}</Link>
                                    </span>
                                  </div>
                                ) : (
                                  <span className="text-xs text-ink-3">No official logo</span>
                                )}
                              </td>
                              <td className={`${tdCls} text-xs text-ink-2`}>
                                {r.lastRun ? `${capitalize(r.lastRun.status)}${r.lastRun.finishedAt ? ` · ${r.lastRun.finishedAt} UTC` : ""}${r.lastRun.note ? ` · ${r.lastRun.note}` : ""}` : "Not run yet"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </SectionCard>

      <SectionCard title="Fetch log" description="The latest image URLs considered by the logo and project-image runs, including everything skipped and why.">
        {log.rows.length === 0 ? (
          <EmptyState icon={ListChecks} title="No runs yet">Nothing has been fetched.</EmptyState>
        ) : (
          <div className={tableWrapCls}>
            <table className={tableCls}>
              <thead>
                <tr>
                  <th className={thCls} scope="col">When (UTC)</th>
                  <th className={thCls} scope="col">Run</th>
                  <th className={thCls} scope="col">Decision</th>
                  <th className={thCls} scope="col">Image / page</th>
                  <th className={thCls} scope="col">Reason</th>
                </tr>
              </thead>
              <tbody className={tbodyCls}>
                {log.rows.map((r) => (
                  <tr key={r.id}>
                    <td className={`${tdCls} whitespace-nowrap text-xs tabular-nums text-ink-2`}>{r.createdAt}</td>
                    <td className={`${tdCls} text-xs`}>{r.runKind === "logo" ? "Logo" : `Images${r.projectName ? `: ${displayName(r.projectName)}` : ""}`}</td>
                    <td className={tdCls}><Badge tone={r.decision === "stored" ? "verified" : r.decision === "failed" ? "danger" : "neutral"}>{DECISION_LABEL[r.decision] ?? r.decision}</Badge></td>
                    <td className={`${tdCls} max-w-xs text-xs`}>
                      {(() => {
                        const href = r.imageUrl ?? r.pageUrl;
                        return href ? (
                          <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="break-all text-accent underline">{href}</a>
                        ) : "None";
                      })()}
                    </td>
                    <td className={`${tdCls} text-xs text-ink-2`}>{r.reason ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>
    </div>
  );
}
