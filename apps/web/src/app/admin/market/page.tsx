import Link from "next/link";
import { JobPanel } from "@/components/admin/JobPanel";
import { TableFilters } from "@/components/admin/TableFilters";
import { Badge, PageHeader, Pager, SectionCard, tableCls, tableWrapCls, tbodyCls, tdCls, thCls, type BadgeTone } from "@/components/admin/Page";
import { Stat, StatGrid } from "@/components/admin/Stat";
import { ArrowSquareOut, Buildings, CurrencyInr, MagnifyingGlass, Sparkle, Stack } from "@/components/icons";
import { btn, inputCls } from "@/components/ui";
import { filterHref, filterParams, hasActiveFilters, parseFilters } from "@/lib/admin-filters";
import { hasRole } from "@/lib/auth";
import { requireRole } from "@/lib/authz";
import { formatInr } from "@/lib/format";
import { EMPTY_DEFAULTS, type EntryDefaults } from "@/lib/market/form";
import { formatAreaRange } from "@/lib/market/parse";
import { formatDay, MARKET_SOURCES, marketSource } from "@/lib/market/sources";
import { ENTRY_CONFIDENCES, getPickedProject, marketStats, projectEntries, recentEntries, searchProjects, sourceAccess, type AdminEntry } from "@/lib/market/store";
import { DismissNewProjectForm, MarketEntryForm, WithdrawForm } from "./MarketForms";
import { listNewProjects } from "@/lib/market/listing-extra";

export const dynamic = "force-dynamic";
export const metadata = { title: "Market data" };

const ACCESS: Record<string, { tone: BadgeTone; label: string }> = {
  automated: { tone: "verified", label: "Automated" },
  manual_only: { tone: "neutral", label: "Manual only" },
  licensed_only: { tone: "info", label: "Licence needed" },
  blocked_captcha: { tone: "danger", label: "Blocked (CAPTCHA)" },
  blocked_auth: { tone: "danger", label: "Blocked (login)" },
  policy_excluded: { tone: "danger", label: "Excluded by terms" },
};

const CONF: Record<string, { tone: BadgeTone; label: string }> = {
  verified: { tone: "verified", label: "MahaRERA" },
  developer_claim: { tone: "accent", label: "Developer claim" },
  manual_cited: { tone: "info", label: "Cited" },
  portal_claim: { tone: "indicative", label: "Portal (automated)" },
  licensed_feed: { tone: "info", label: "Licensed feed" },
};

const price = (min: number | null, max: number | null) => (min == null ? "—" : max != null && max !== min ? `${formatInr(min)} – ${formatInr(max)}` : formatInr(min));
const today = () => new Date().toISOString().slice(0, 10);
const linkCls = "font-medium text-accent underline underline-offset-2 hover:text-ink";

/** Defaults for the form from an existing entry (typically an automated portal read) — staff must re-check the page. */
function prefillFrom(e: AdminEntry): EntryDefaults {
  const src = e.sourceCode && marketSource(e.sourceCode)?.manual ? e.sourceCode : "developer_official";
  const lakhs = (v: number | null) => (v == null ? "" : String(v));
  return {
    sourceCode: src, sourceUrl: e.url ?? "", priceMin: lakhs(e.priceMin), priceMax: lakhs(e.priceMax), priceBasis: e.priceBasis, priceOnRequest: e.onRequest,
    possession: e.possession ?? "",
    configs: e.configs.map((c) => ({ label: c.label, carpetMin: c.carpetMin == null ? "" : String(c.carpetMin), carpetMax: c.carpetMax == null ? "" : String(c.carpetMax), priceMin: lakhs(c.priceMin), priceMax: lakhs(c.priceMax) })),
    prefillNote: `Pre-filled from the ${e.kind === "automated" ? "automated read" : "entry"} of ${e.sourceName} on ${e.day}. Open the source page and check every value before saving.`,
  };
}

function EntriesTable({ entries, caption, showProject, prefillBase, canWithdraw }: { entries: AdminEntry[]; caption: string; showProject?: boolean; prefillBase?: string; canWithdraw: boolean }) {
  return (
    <div className={tableWrapCls}>
      <table className={tableCls}>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {showProject && <th scope="col" className={thCls}>Project</th>}
            <th scope="col" className={thCls}>Source</th>
            <th scope="col" className={thCls}>Price</th>
            <th scope="col" className={thCls}>Configurations (carpet sq ft)</th>
            <th scope="col" className={thCls}>Possession</th>
            <th scope="col" className={thCls}>Read / by</th>
            <th scope="col" className={thCls}>Actions</th>
          </tr>
        </thead>
        <tbody className={tbodyCls}>
          {entries.map((e) => {
            const c = CONF[e.confidence ?? ""] ?? { tone: "neutral" as const, label: e.confidence ?? e.kind };
            return (
              <tr key={e.group}>
                {showProject && (
                  <td className={tdCls}>
                    <Link href={`/admin/market?project=${e.projectId}`} className={linkCls}>{e.projectName}</Link>
                    <div className="text-xs text-ink-3">{e.reraId}</div>
                  </td>
                )}
                <td className={tdCls}>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-ink">{e.sourceName}</span>
                    <Badge tone={c.tone}>{c.label}</Badge>
                    <Badge tone={e.isPublic ? "verified" : "neutral"}>{e.isPublic ? "Public" : "Internal"}</Badge>
                  </div>
                  {e.url && (
                    <a href={e.url} target="_blank" rel="noopener nofollow noreferrer" className="mt-0.5 inline-flex max-w-[22rem] items-center gap-1 truncate text-xs text-accent underline underline-offset-2">
                      {e.url.replace(/^https?:\/\//, "").slice(0, 70)}
                      <ArrowSquareOut size={12} aria-hidden />
                    </a>
                  )}
                  {e.kind === "automated" && <div className="text-xs text-ink-3">matched by {e.matchMethod === "rera_on_page" ? "RERA number on page" : "name + locality + developer"}</div>}
                </td>
                <td className={`${tdCls} whitespace-nowrap tabular-nums`}>
                  {e.onRequest ? "On request" : price(e.priceMin, e.priceMax)}
                  {e.priceBasis !== "unknown" && <div className="text-xs text-ink-3">{e.priceBasis === "all_inclusive" ? "all-inclusive" : "base price"}</div>}
                </td>
                <td className={`${tdCls} text-xs`}>
                  {e.configs.length ? (
                    <ul className="space-y-0.5">
                      {e.configs.map((x) => (
                        <li key={x.label} className="tabular-nums">
                          <span className="font-medium text-ink">{x.label}</span> {formatAreaRange(x.carpetMin, x.carpetMax)}
                          {x.priceMin != null && <span className="text-ink-2"> · {price(x.priceMin, x.priceMax)}</span>}
                        </li>
                      ))}
                    </ul>
                  ) : "—"}
                </td>
                <td className={`${tdCls} whitespace-nowrap`}>{e.possession ?? "—"}</td>
                <td className={`${tdCls} whitespace-nowrap text-xs text-ink-2`}>
                  {formatDay(e.day)}
                  <div className="text-ink-3">{e.enteredBy ?? (e.kind === "automated" ? "collector" : "—")}</div>
                </td>
                <td className={tdCls}>
                  <div className="flex flex-col items-start gap-1.5">
                    {prefillBase && e.sourceCode && marketSource(e.sourceCode)?.manual && (
                      <Link href={`${prefillBase}&prefill=${encodeURIComponent(e.group)}#capture`} className={btn({ variant: "secondary", size: "sm" })}>Use as starting point</Link>
                    )}
                    {canWithdraw && e.kind === "manual" && e.group.startsWith("manual:") && <WithdrawForm group={e.group} />}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const MANUAL_PER_PAGE = 20;
const AUTO_PER_PAGE = 15;
const SPEC = {
  q: true, dates: true, selects: { source: MARKET_SOURCES.map((s) => s.code), confidence: ENTRY_CONFIDENCES }, sorts: ["read"],
} as const;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function MarketPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Agents (sales) and above may capture (owner decision 2026-11-17); withdrawing an entry stays editor+.
  const user = await requireRole("agent");
  const canWithdraw = hasRole(user, "editor");
  const raw = await searchParams;
  // `pq` = project search in the capture card; `q` and the rest belong to the entries filter bar.
  const sp = { pq: one(raw.pq), project: one(raw.project), prefill: one(raw.prefill) };
  const ff = parseFilters(raw, SPEC);
  const ef = { q: ff.q, source: ff.sel.source, confidence: ff.sel.confidence, from: ff.from, to: ff.to, page: ff.page, dir: ff.dir };
  const projectId = Number(sp.project ?? NaN);
  const [stats, access, recentManual, recentAuto, results, picked, newProjects] = await Promise.all([
    marketStats(), sourceAccess(), recentEntries("manual", MANUAL_PER_PAGE, ef), recentEntries("automated", AUTO_PER_PAGE, ef),
    sp.pq ? searchProjects(sp.pq) : Promise.resolve([]),
    Number.isInteger(projectId) && projectId > 0 ? getPickedProject(projectId) : Promise.resolve(null),
    listNewProjects(50),
  ]);
  const entries = picked ? await projectEntries(picked.id) : [];
  const pre = sp.prefill ? entries.find((e) => e.group === sp.prefill) : undefined;
  const defaults = pre ? prefillFrom(pre) : EMPTY_DEFAULTS;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Market data"
        description="Prices, configurations with carpet areas, and possession per project. Developer websites are the preferred source. Portals are used only as far as their robots.txt and terms allow: two are collected automatically and may be shown publicly as the lowest-ranked source (Housiey, owner decision 2026-11-17; Mumbai Property Exchange, owner permission 2026-12-17, which also covers its locations, photos and videos), most may only be read by staff (internal), and Square Yards not at all. Every value keeps its URL, date and confidence."
        actions={canWithdraw ? <Link href="/admin/enrichment" className={btn({ variant: "secondary" })}>Developer sites</Link> : undefined}
      />

      <StatGrid cols={4}>
        <Stat label="Projects with a public price" value={stats.publicPriced} hint={Object.entries(stats.byBasis).map(([k, v]) => `${v} ${k.replace("_", " ")}`).join(" · ") || "none yet"} icon={CurrencyInr} tone={stats.publicPriced ? "verified" : "default"} />
        <Stat label="Manual entries" value={stats.manualEntries} hint={`${stats.manualProjects} project(s)`} icon={Buildings} />
        <Stat label="Portal pages matched" value={stats.autoPages} hint={`${stats.autoProjects} project(s), automated`} icon={Sparkle} />
        <Stat label="With portal configurations" value={stats.autoWithConfigs} hint={`${stats.autoPriced} with a portal price`} icon={Stack} />
      </StatGrid>

      <SectionCard id="capture" title="Capture from a source" description="Pick a project, open the source page, and record what it states. Values are saved with the URL, the date you read it and your account (audit log). Photos are never copied by hand; only Mumbai Property Exchange media is imported, under the owner's permission.">
        <form method="get" className="flex flex-wrap items-end gap-2" role="search">
          <div className="min-w-[16rem] flex-1">
            <label htmlFor="mk-q" className="block text-sm font-medium text-ink">Find project</label>
            <input id="mk-q" name="pq" defaultValue={sp.pq ?? ""} placeholder="Name, MahaRERA number (P5…) or #id" className={`${inputCls} mt-1`} />
          </div>
          <button type="submit" className={btn({ variant: "secondary" })}><MagnifyingGlass size={20} aria-hidden />Search</button>
        </form>
        {sp.pq && (
          results.length ? (
            <ul className="divide-y divide-line rounded-md border border-line">
              {results.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span>
                    <span className="font-medium text-ink">{r.name}</span>
                    <span className="text-ink-3"> · {r.reraId}{r.area ? ` · ${r.area}` : ""}{r.developer ? ` · ${r.developer}` : ""}</span>
                  </span>
                  <Link href={`/admin/market?project=${r.id}#capture`} className={btn({ variant: picked?.id === r.id ? "primary" : "secondary", size: "sm" })}>Select</Link>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-ink-2">No project matches “{sp.pq}”.</p>
        )}

        {picked ? (
          <div className="space-y-5 border-t border-line pt-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-base font-semibold text-ink">
                {picked.name} <span className="font-normal text-ink-3">· {picked.reraId}{picked.area ? ` · ${picked.area}` : ""}</span>
              </h3>
              <Link href={`/projects/${picked.slug}#configs`} className={linkCls} target="_blank">Public page</Link>
            </div>
            {entries.length > 0 && (
              <EntriesTable entries={entries} caption={`Market data recorded for ${picked.name}`} prefillBase={`/admin/market?project=${picked.id}`} canWithdraw={canWithdraw} />
            )}
            <MarketEntryForm key={`${picked.id}:${sp.prefill ?? ""}`} projectId={picked.id} defaults={defaults} today={today()} />
          </div>
        ) : (
          <p className="text-sm text-ink-2">Search for a project and select it to record market data.</p>
        )}
      </SectionCard>

      <SectionCard
        id="new-projects"
        title={`New projects seen on Mumbai Property Exchange (${newProjects.total})`}
        description="MMR projects listed under a MahaRERA number that is not in our register yet (usually registered after the last MahaRERA import). Create a draft for the ones you want, or dismiss them."
      >
        {newProjects.rows.length === 0 ? (
          <p className="text-sm text-ink-2">None waiting. New ones appear as the collection runs.</p>
        ) : (
          <div className={tableWrapCls}>
            <table className={tableCls}>
              <caption className="sr-only">New projects seen on Mumbai Property Exchange</caption>
              <thead>
                <tr>
                  <th scope="col" className={thCls}>Project</th>
                  <th scope="col" className={thCls}>MahaRERA</th>
                  <th scope="col" className={thCls}>Location</th>
                  <th scope="col" className={thCls}>Price · homes</th>
                  <th scope="col" className={thCls}><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className={tbodyCls}>
                {newProjects.rows.map((r) => (
                  <tr key={r.reraId} data-new-project={r.reraId}>
                    <td className={tdCls}>
                      <a href={r.url} target="_blank" rel="noopener noreferrer" className="font-medium text-accent underline-offset-2 hover:underline">
                        {r.name ?? "Unnamed"}<ArrowSquareOut size={14} aria-hidden className="ml-1 inline" /><span className="sr-only"> (opens MPE in a new tab)</span>
                      </a>
                      {r.developer && <div className="text-xs text-ink-3">{r.developer}</div>}
                    </td>
                    <td className={`${tdCls} tabular-nums`}>{r.reraId}</td>
                    <td className={tdCls}>{[r.address ?? r.locality, r.pincode].filter(Boolean).join(" · ") || "—"}{r.hasPin && <div className="text-xs text-ink-3">has map pin</div>}</td>
                    <td className={tdCls}>
                      {r.priceMin ? `${formatInr(r.priceMin)}${r.priceMax ? ` – ${formatInr(r.priceMax)}` : ""}` : "—"}
                      {(r.configs || r.units || r.possession) && <div className="text-xs text-ink-3">{[r.configs, r.units ? `${r.units} homes` : null, r.possession ? `possession ${r.possession}` : null].filter(Boolean).join(" · ")}</div>}
                    </td>
                    <td className={`${tdCls} whitespace-nowrap`}>
                      <div className="flex flex-wrap items-center gap-2">
                        <Link href={`/admin/projects/new?dq=${encodeURIComponent((r.developer ?? r.name ?? "").slice(0, 60))}`} className={btn({ variant: "secondary", size: "sm" })}>Create draft</Link>
                        {canWithdraw && <DismissNewProjectForm reraId={r.reraId} />}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <SectionCard title="Source rules" description="From the compliance audit of robots.txt and terms of use (docs/MARKET_DATA.md has the exact clauses). Changing a rule needs a new audit, not a setting.">
        <div className={tableWrapCls}>
          <table className={tableCls}>
            <caption className="sr-only">Market data sources and permitted use</caption>
            <thead>
              <tr>
                <th scope="col" className={thCls}>Source</th>
                <th scope="col" className={thCls}>Access</th>
                <th scope="col" className={thCls}>Automated</th>
                <th scope="col" className={thCls}>Manual</th>
                <th scope="col" className={thCls}>Public</th>
                <th scope="col" className={thCls}>Why</th>
              </tr>
            </thead>
            <tbody className={tbodyCls}>
              {MARKET_SOURCES.map((s) => {
                const a = s.registryCode ? access.get(s.registryCode) : undefined;
                const badge = a ? ACCESS[a.access] ?? { tone: "neutral" as const, label: a.access } : null;
                const yes = (v: boolean) => <Badge tone={v ? "verified" : "neutral"}>{v ? "Yes" : "No"}</Badge>;
                return (
                  <tr key={s.code}>
                    <th scope="row" className={`${tdCls} text-left font-medium text-ink`}>
                      {s.name}
                      {s.termsUrl && (
                        <a href={s.termsUrl} target="_blank" rel="noopener nofollow noreferrer" className="block text-xs font-normal text-accent underline underline-offset-2">terms</a>
                      )}
                    </th>
                    <td className={tdCls}>{badge ? <Badge tone={badge.tone}>{badge.label}</Badge> : "—"}{a?.checked && <div className="mt-0.5 text-xs text-ink-3">checked {a.checked}</div>}</td>
                    <td className={tdCls}>{yes(s.automated)}</td>
                    <td className={tdCls}>{yes(s.manual)}</td>
                    <td className={tdCls}>{yes(s.publicDisplay)}</td>
                    <td className={`${tdCls} max-w-xl text-xs text-ink-2`}>{s.verdict}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </SectionCard>

      <SectionCard title="Recent manual entries" description="The filters apply to the manual entries here and to the collected portal pages below.">
        <TableFilters
          label="Filter market entries"
          values={filterParams(ff)}
          resultLabel={`${recentManual.length} manual · ${recentAuto.length} collected on this page`}
          fields={[
            { kind: "search", label: "Search entries", placeholder: "Project, RERA number, source or URL" },
            { kind: "select", name: "source", label: "Source", options: MARKET_SOURCES.map((s) => ({ value: s.code, label: s.name })), allLabel: "All sources" },
            { kind: "select", name: "confidence", label: "Confidence", options: ENTRY_CONFIDENCES.map((c) => ({ value: c, label: CONF[c]?.label ?? c })), allLabel: "Any confidence" },
            { kind: "dates", label: "Read between" },
            { kind: "sort", options: [{ value: "read", label: "Date read" }] },
          ]}
        />
        {recentManual.length ? <EntriesTable entries={recentManual} caption="Recent manual entries" showProject canWithdraw={canWithdraw} /> : <p className="text-sm text-ink-2">{hasActiveFilters(ff) ? "No manual entries match these filters." : "No manual entries yet."}</p>}
        <Pager
          prev={ff.page > 1 ? filterHref("/admin/market", ff, { page: ff.page - 1 }) : null}
          next={recentManual.length === MANUAL_PER_PAGE || recentAuto.length === AUTO_PER_PAGE ? filterHref("/admin/market", ff, { page: ff.page + 1 }) : null}
        />
      </SectionCard>

      <JobPanel kinds={["market.housiey"]} user={user} title="Run Housiey collection" description="Runs npm run market:collect -- --source housiey, then market:refresh, in the background (robots.txt and ≥ 5 s per request unchanged). One run at a time; logs on the Jobs page." />

      <SectionCard
        title="Automated collection (Housiey, Mumbai Property Exchange)"
        description="Facts read automatically from the two portals whose robots.txt and terms permit it. Stored as portal claims and never merged into verified data. Both may be the public price when no stronger source exists (Housiey: owner decision 2026-11-17; MPE: owner permission 2026-12-17). MPE pages also add map pins, empty address / PIN / unit fields, and photos, floor plans, videos and PDFs (npm run mpe:media). MPE allows about 40 requests before answering HTTP 429, so scripts/mpe-drip.sh runs one batch an hour and resumes from the cache."
      >
        <pre className="overflow-x-auto rounded-md bg-surface-2 p-3 text-xs text-ink">{`npm run market:collect -- --source housiey --max-pages 200
npm run market:collect -- --source mpe --newest-first --max-pages 9000 --delay-s 10 --stop-on-first-refusal
npm run mpe:media -- --max-files 300   # photos, floor plans, videos, PDFs of matched projects
bash scripts/mpe-drip.sh               # both, hourly, until done (log: data/raw/market/mpe-drip.log)
npm run market:audit      # re-check robots.txt of every source
npm run market:refresh    # recompute public prices after enrichment approvals`}</pre>
        {stats.bySource.length > 0 && (
          <div className={tableWrapCls}>
            <table className={tableCls}>
              <caption className="sr-only">Market rows by source</caption>
              <thead>
                <tr>
                  <th scope="col" className={thCls}>Source</th>
                  <th scope="col" className={thCls}>Kind</th>
                  <th scope="col" className={thCls}>Pages / entries</th>
                  <th scope="col" className={thCls}>Projects</th>
                  <th scope="col" className={thCls}>With price</th>
                  <th scope="col" className={thCls}>With carpet configs</th>
                </tr>
              </thead>
              <tbody className={tbodyCls}>
                {stats.bySource.map((r) => (
                  <tr key={`${r.source}:${r.kind}`}>
                    <td className={tdCls}>{marketSource(r.source)?.name ?? r.source}</td>
                    <td className={tdCls}>{r.kind.replace("_", " ")}</td>
                    <td className={`${tdCls} tabular-nums`}>{r.pages.toLocaleString("en-IN")}</td>
                    <td className={`${tdCls} tabular-nums`}>{r.projects.toLocaleString("en-IN")}</td>
                    <td className={`${tdCls} tabular-nums`}>{r.priced.toLocaleString("en-IN")}</td>
                    <td className={`${tdCls} tabular-nums`}>{r.configs.toLocaleString("en-IN")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {stats.lastRuns.length > 0 && (
          <ul className="space-y-1 text-xs text-ink-2">
            {stats.lastRuns.map((r, i) => <li key={i}><span className="tabular-nums text-ink-3">{r.at}</span> · {r.summary}</li>)}
          </ul>
        )}
        {recentAuto.length > 0 && <EntriesTable entries={recentAuto} caption="Recently collected portal pages" showProject canWithdraw={canWithdraw} />}
      </SectionCard>
    </div>
  );
}
