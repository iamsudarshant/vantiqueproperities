import Link from "next/link";
import { Badge, PageHeader, Pager, SectionCard, tableCls, tableWrapCls, tbodyCls, tdCls, thCls, type BadgeTone } from "@/components/admin/Page";
import { Stat, StatGrid } from "@/components/admin/Stat";
import { ArrowSquareOut, CurrencyInr, FileCsv, MapPin, Scales } from "@/components/icons";
import { btn } from "@/components/ui";
import { TableFilters } from "@/components/admin/TableFilters";
import { filterHref, filterParams, parseFilters, Where } from "@/lib/admin-filters";
import { query } from "@/lib/db";
import { hasRole } from "@/lib/auth";
import { requireRole } from "@/lib/authz";
import { litigationCounts } from "@/lib/sources/litigation";
import { locationCounts } from "@/lib/sources/location";
import { listingCounts } from "@/lib/sources/market";
import { latestRates } from "@/lib/sources/ready-reckoner";
import { sourceRegistry } from "@/lib/sources/review";
import { FeedImportForm, LitigationImportForm, LitigationManualForm, ListingManualForm, RrImportForm, RrManualForm } from "./DataImportForms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Data imports" };

const ACCESS: Record<string, { tone: BadgeTone; label: string }> = {
  automated: { tone: "verified", label: "Automated" },
  manual_only: { tone: "neutral", label: "Manual only" },
  licensed_only: { tone: "info", label: "Licence needed" },
  blocked_captcha: { tone: "danger", label: "Blocked (CAPTCHA)" },
  blocked_auth: { tone: "danger", label: "Blocked (login)" },
  policy_excluded: { tone: "danger", label: "Excluded by terms" },
};
const AGENT: Record<string, string> = { E: "Litigation", F: "Market listings", H: "Location & valuation" };

const ACTION_LABEL: Record<string, string> = {
  "sources.litigation_import": "Litigation CSV",
  "sources.litigation_manual": "Litigation case (manual)",
  "sources.litigation_accept": "Litigation match accepted",
  "sources.litigation_reject": "Litigation match rejected",
  "sources.listing_feed_import": "Licensed listing feed",
  "sources.listing_manual": "Listing (manual)",
  "sources.ready_reckoner_import": "Ready-reckoner CSV",
  "sources.ready_reckoner_manual": "Ready-reckoner rate (manual)",
  "sources.location_context_run": "Location context run",
  "sources.conflict_resolve": "Conflict resolved",
};

function summary(json: string | null): string {
  if (!json) return "";
  try {
    const j = JSON.parse(json) as Record<string, unknown>;
    return Object.entries(j)
      .filter(([, v]) => v != null && typeof v !== "object")
      .slice(0, 8)
      .map(([k, v]) => `${k.replace(/_/g, " ")}: ${String(v)}`)
      .join(" · ");
  } catch {
    return "";
  }
}

const ACTIVITY_PER_PAGE = 15;
const ACTIONS = Object.keys(ACTION_LABEL);
const AGENTS = Object.keys(AGENT);
const ACCESS_KEYS = Object.keys(ACCESS);

export default async function DataImportsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireRole("editor");
  const isAdmin = hasRole(user, "admin");
  const sp = await searchParams;
  // Two independent filter sets on one page (distinct param names): source registry (area/access) and activity (q/action/dates).
  const sf = parseFilters(sp, { selects: { area: AGENTS, access: ACCESS_KEYS } });
  const af = parseFilters(sp, { q: true, dates: true, selects: { action: ACTIONS } });
  const aw = new Where("a.action LIKE 'sources.%'");
  aw.addIf(af.sel.action, "a.action = ?", af.sel.action);
  aw.search(["a.action", "a.entity_id", "u.email", "u.phone", "a.diff_json"], af.q);
  aw.dateRange("a.created_at", af.from, af.to);
  const [lit, listings, loc, rates, registryAll, [{ n: activityCount }], recent] = await Promise.all([
    litigationCounts(), listingCounts(), locationCounts(), latestRates(10), sourceRegistry(),
    query<{ n: number }>(`SELECT COUNT(*) n FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id WHERE ${aw.sql}`, aw.params),
    query<{ id: number; action: string; diff_json: string | null; created_at: string; email: string | null }>(
      `SELECT a.id, a.action, a.diff_json, a.created_at, COALESCE(u.email, u.phone) email FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
        WHERE ${aw.sql} ORDER BY a.id DESC LIMIT ? OFFSET ?`,
      [...aw.params, ACTIVITY_PER_PAGE, (af.page - 1) * ACTIVITY_PER_PAGE],
    ),
  ]);
  const registry = registryAll.filter((s) => (!sf.sel.area || s.agent === sf.sel.area) && (!sf.sel.access || s.access === sf.sel.access));
  const sourceParams = filterParams(sf);
  const activityParams = filterParams(af);
  const activityTotal = Number(activityCount);
  const activityPages = Math.ceil(activityTotal / ACTIVITY_PER_PAGE);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Data imports"
        description="Litigation, market listings and ready-reckoner rates come from people or licensed providers, never from scraping: court sites and IGR are CAPTCHA-gated, and listing portals forbid automated extraction. Every import can be checked with a dry run first."
        actions={<Link href="/admin/review" className={btn({ variant: "secondary" })}>Review queue</Link>}
      />

      <StatGrid cols={4}>
        <Stat label="Litigation cases" value={(lit.accepted ?? 0) + (lit.pending ?? 0) + (lit.rejected ?? 0)} hint={`${lit.pending ?? 0} awaiting review`} icon={Scales} tone={lit.pending ? "indicative" : "default"} />
        <Stat label="Market listings" value={listings.total} hint={`${listings.licensed} licensed feed · ${listings.manual} manual`} icon={FileCsv} />
        <Stat label="Located registrations" value={loc.located} hint={`${loc.withContext} with nearby places (${loc.rows} rows)`} icon={MapPin} />
        <Stat label="Ready-reckoner rates" value={loc.rrRates} icon={CurrencyInr} />
      </StatGrid>

      <SectionCard title="Source access" description="What each source may be used for (source_registry). Blocked and excluded sources are never fetched automatically.">
        <TableFilters
          label="Filter sources"
          values={sourceParams}
          keep={activityParams}
          resultLabel={`${registry.length} of ${registryAll.length} sources`}
          fields={[
            { kind: "select", name: "area", label: "Area", options: AGENTS.map((a) => ({ value: a, label: AGENT[a] })), allLabel: "All areas" },
            { kind: "select", name: "access", label: "Access", options: ACCESS_KEYS.map((a) => ({ value: a, label: ACCESS[a].label })), allLabel: "Any access" },
          ]}
        />
        <div className={tableWrapCls}>
          <table className={tableCls}>
            <caption className="sr-only">Source access status</caption>
            <thead>
              <tr>
                <th scope="col" className={thCls}>Area</th><th scope="col" className={thCls}>Source</th><th scope="col" className={thCls}>Access</th><th scope="col" className={thCls}>Notes</th>
              </tr>
            </thead>
            <tbody className={tbodyCls}>
              {registry.map((s) => {
                const a = ACCESS[s.access] ?? { tone: "neutral" as const, label: s.access };
                return (
                  <tr key={s.code}>
                    <td className={`${tdCls} whitespace-nowrap`}>{AGENT[s.agent] ?? s.agent}</td>
                    <td className={tdCls}>
                      {s.base_url ? (
                        <a href={s.base_url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-accent underline">
                          {s.name}<ArrowSquareOut size={14} aria-hidden />
                        </a>
                      ) : s.name}
                    </td>
                    <td className={tdCls}><Badge tone={a.tone}>{a.label}</Badge></td>
                    <td className={`${tdCls} text-xs text-ink-2`}>{s.notes}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </SectionCard>

      <SectionCard
        id="litigation"
        title="Litigation"
        description="MahaRERA complaints match by RERA number (1.0). Court cases match by CIN (0.9), exact legal name + registered address (0.9), exact legal name (0.7) or a similar name (0.4, sent to review). A person's name alone never matches."
      >
        <LitigationImportForm />
        <div className="border-t border-line pt-4">
          <h3 className="mb-3 text-base font-semibold text-ink">Add one case</h3>
          <LitigationManualForm />
        </div>
      </SectionCard>

      <SectionCard
        id="listings"
        title="Market listings"
        description="Only a licensed feed supplied by the owner, or a listing entered by hand. A row is kept only when its RERA number is a registration. Mismatches with MahaRERA unit types (carpet area off by more than 5%, a configuration MahaRERA does not list, possession date) go to the review queue; MahaRERA values are never changed."
      >
        {isAdmin ? (
          <FeedImportForm />
        ) : (
          <p className="text-sm text-ink-2">An admin imports licensed feeds (they confirm the licence). Editors can add single listings below.</p>
        )}
        <div className="border-t border-line pt-4">
          <h3 className="mb-3 text-base font-semibold text-ink">Add one listing</h3>
          <ListingManualForm />
        </div>
      </SectionCard>

      <SectionCard
        id="ready-reckoner"
        title="Ready-reckoner rates"
        description="Transcribed from the official IGR Maharashtra annual statement of rates. IGR Index II (registered transactions) is CAPTCHA-gated and is not collected."
      >
        <RrImportForm />
        <div className="border-t border-line pt-4">
          <h3 className="mb-3 text-base font-semibold text-ink">Add one rate</h3>
          <RrManualForm />
        </div>
        {rates.length > 0 && (
          <div className={tableWrapCls}>
            <table className={tableCls}>
              <caption className="sr-only">Latest ready-reckoner rates</caption>
              <thead>
                <tr>
                  <th scope="col" className={thCls}>Year</th><th scope="col" className={thCls}>Area</th><th scope="col" className={thCls}>Zone</th>
                  <th scope="col" className={`${thCls} text-right`}>₹ per sq m</th><th scope="col" className={thCls}>Source</th>
                </tr>
              </thead>
              <tbody className={tbodyCls}>
                {rates.map((r) => (
                  <tr key={r.id}>
                    <td className={`${tdCls} tabular-nums`}>{r.year}</td>
                    <td className={tdCls}>{[r.village, r.taluka, r.district].filter(Boolean).join(", ")}</td>
                    <td className={tdCls}>{r.zone ?? "–"}</td>
                    <td className={`${tdCls} text-right tabular-nums`}>{Number(r.rate_per_sqm).toLocaleString("en-IN")}</td>
                    <td className={`${tdCls} text-xs text-ink-2`}>{r.source_ref}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <SectionCard id="activity" title="Recent activity" description="Imports, manual entries and reviews for these sources (from the audit log).">
        <TableFilters
          label="Filter activity"
          values={activityParams}
          keep={sourceParams}
          resultLabel={`${activityTotal.toLocaleString("en-IN")} entr${activityTotal === 1 ? "y" : "ies"}`}
          fields={[
            { kind: "search", label: "Search", placeholder: "Action, user or details" },
            { kind: "select", name: "action", label: "Activity", options: ACTIONS.map((a) => ({ value: a, label: ACTION_LABEL[a] })), allLabel: "All activity" },
            { kind: "dates", label: "When (UTC)" },
          ]}
        />
        {recent.length === 0 ? (
          <p className="text-sm text-ink-3">{Object.keys(activityParams).length ? "No activity matches these filters." : "Nothing yet."}</p>
        ) : (
          <ul className="divide-y divide-line text-sm">
            {recent.map((a) => (
              <li key={a.id} className="py-2">
                <p className="font-medium text-ink">{ACTION_LABEL[a.action] ?? a.action}</p>
                <p className="text-xs text-ink-3">
                  {String(a.created_at)} UTC · {a.email ?? "command line"}{summary(a.diff_json) ? ` · ${summary(a.diff_json)}` : ""}
                </p>
              </li>
            ))}
          </ul>
        )}
        <Pager
          prev={af.page > 1 ? filterHref("/admin/data-imports", af, { page: af.page - 1 }, sourceParams) : null}
          next={af.page < activityPages ? filterHref("/admin/data-imports", af, { page: af.page + 1 }, sourceParams) : null}
          prevLabel="Newer"
          nextLabel="Older"
        />
      </SectionCard>
    </div>
  );
}
