import Link from "next/link";
import { Badge, PageHeader, Pager, SectionCard, SegmentLinks, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { ArrowSquareOut, Checks, MagnifyingGlass, Scales } from "@/components/icons";
import { btn, EmptyState, inputCls, labelCls } from "@/components/ui";
import { requireRole } from "@/lib/authz";
import { query } from "@/lib/db";
import { describeTarget, FORUM_LABEL, FORUMS, legalCounts, listLegalQueue, searchLegalTargets, SOURCE_SHORT_NAME } from "@/lib/legal/store";
import { LegalReview, ManualLegalForm } from "./LegalForms";
import { BulkBar, BulkProvider, RowSelect } from "@/components/admin/BulkBar";
import { JobPanel } from "@/components/admin/JobPanel";
import { TableFilters } from "@/components/admin/TableFilters";
import { filterHref, filterParams, parseFilters } from "@/lib/admin-filters";
import { bulkLegalAction } from "./actions";
import { LEGAL_METHODS, legalFilter, legalSourceCodes, legalSpec } from "./filters";

export const dynamic = "force-dynamic";
export const metadata = { title: "Legal records" };

const STATUSES = ["pending", "accepted", "rejected"] as const;
const PER_PAGE = 50;

const METHOD_LABEL: Record<string, string> = {
  cin_or_name_address: "CIN / LLPIN", legal_name: "exact legal name", fuzzy_name: "name candidate", rera_no: "RERA number", manual: "entered by staff",
};

const ACCESS_TONE: Record<string, "verified" | "indicative" | "danger" | "neutral" | "info"> = {
  automated: "verified", manual_only: "indicative", licensed_only: "info", blocked_captcha: "danger", blocked_auth: "danger", policy_excluded: "neutral",
};

export default async function LegalAdminPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireRole("editor");
  const sp = await searchParams;
  const f = parseFilters(sp, legalSpec(await legalSourceCodes()));
  const lf = legalFilter(f);
  const { status, source } = lf;
  const page = f.page;
  // Manual-capture search uses its own param (tq) so it never collides with the table search (q).
  const tqRaw = Array.isArray(sp.tq) ? sp.tq[0] : sp.tq;
  const q = (tqRaw ?? "").slice(0, 100);
  const targetRaw = Array.isArray(sp.target) ? sp.target[0] : sp.target;
  const target = targetRaw && /^(rera:P\w{11,14}|dev:\d{1,12})$/i.test(targetRaw) ? targetRaw : null;

  const [counts, queue, results, targetLabel, sources, crawl] = await Promise.all([
    legalCounts(),
    listLegalQueue({ ...lf, page, perPage: PER_PAGE }),
    q && !target ? searchLegalTargets(q) : Promise.resolve([]),
    target ? describeTarget(target) : Promise.resolve(null),
    query<{ code: string; name: string; access: string; notes: string | null; checked: string | null }>(
      "SELECT code, name, access, notes, DATE_FORMAT(last_checked_at, '%Y-%m-%d') checked FROM source_registry WHERE agent = 'E' ORDER BY access = 'automated' DESC, code",
    ),
    query<{ source_code: string; completed_at: string | null; next_page: number; total_pages: number | null; n: number }>(
      `SELECT c.source_code, DATE_FORMAT(c.completed_at, '%Y-%m-%d %H:%i') completed_at, c.next_page, c.total_pages,
              (SELECT COUNT(*) FROM legal_source_records r WHERE r.source_code = c.source_code) n FROM legal_crawl_state c ORDER BY c.source_code`,
    ),
  ]);

  const href = (s: string, src: string | null = source, p = 1) =>
    `${filterHref("/admin/legal", f, { status: s === "pending" ? null : s, source: src, page: p })}#queue`;
  const filter = filterParams(f);
  const pages = Math.max(1, Math.ceil(queue.total / PER_PAGE));
  const forums = FORUMS.map((f) => ({ value: f, label: FORUM_LABEL[f] }));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Legal records"
        description="Insolvency and court records matched to promoters. Exact matches (CIN/LLPIN or exact company/LLP name) are published; name candidates wait here for review. Sources behind a CAPTCHA or login are captured by hand below, always with the official source link."
      >
        <p className="mt-2 flex flex-wrap gap-2 text-sm">
          <Badge tone="indicative">{(counts.byStatus.pending ?? 0).toLocaleString("en-IN")} pending review</Badge>
          <Badge tone="verified">{(counts.byStatus.accepted ?? 0).toLocaleString("en-IN")} published</Badge>
          <Badge tone="neutral">{(counts.byStatus.rejected ?? 0).toLocaleString("en-IN")} rejected</Badge>
        </p>
      </PageHeader>

      <SectionCard id="manual" title="Record a case found by hand"
        description="For MahaRERA complaints and orders, the Appellate Tribunal, eCourts, the Bombay High Court, NCLT and consumer commissions. Pick the project or promoter, then enter what the official record shows.">
        {target && targetLabel ? (
          <>
            <ManualLegalForm target={target} targetLabel={targetLabel} forums={forums} />
            <p><Link href="/admin/legal#manual" className="text-sm font-medium text-accent underline underline-offset-2">Choose a different project or promoter</Link></p>
          </>
        ) : (
          <>
            <form method="get" action="/admin/legal#manual" className="flex flex-wrap items-end gap-2">
              <div className="min-w-0 flex-1 sm:max-w-md">
                <label htmlFor="lg-q" className={labelCls}>Project (RERA ID or name) or promoter (name, CIN or #id)</label>
                <input id="lg-q" name="tq" defaultValue={q} minLength={2} maxLength={100} className={`${inputCls} mt-1`} />
              </div>
              <button type="submit" className={btn({ variant: "secondary" })}><MagnifyingGlass size={16} aria-hidden /> Search</button>
            </form>
            {q && (results.length ? (
              <ul className="divide-y divide-line rounded-lg border border-line">
                {results.map((r) => (
                  <li key={r.target} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                    <span className="min-w-0"><span className="font-medium text-ink">{r.label}</span> <span className="text-ink-3">· {r.detail}</span></span>
                    <Link href={`/admin/legal?target=${encodeURIComponent(r.target)}#manual`} className={btn({ size: "sm" })}>Record a case</Link>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-ink-2">Nothing found for “{q}”.</p>)}
          </>
        )}
      </SectionCard>

      <SectionCard id="queue" title="Records"
        description="Pending rows are name candidates from the automated lists (e.g. Limited vs Private Limited, plural words, a former name). They are not public until approved. Open the source and compare the name and CIN.">
        <SegmentLinks label="Review status" items={STATUSES.map((s) => ({ href: href(s), label: s[0].toUpperCase() + s.slice(1), active: s === status, count: counts.byStatus[s] ?? 0 }))} />
        <SegmentLinks
          label="Source"
          items={[
            { href: href(status, null), label: "All sources", active: !source },
            ...[...new Set(counts.bySource.map((c) => c.source).filter((s): s is string => !!s))].map((s) => ({
              href: href(status, s), label: SOURCE_SHORT_NAME[s] ?? s, active: source === s,
              count: counts.bySource.filter((c) => c.source === s && c.status === status).reduce((a, c) => a + c.n, 0),
            })),
          ]}
        />
        <TableFilters
          label="Filter legal records"
          values={filter}
          resultLabel={`${queue.total.toLocaleString("en-IN")} ${status} record(s) match`}
          fields={[
            { kind: "search", label: "Search", placeholder: "Case no., parties, promoter, RERA ID" },
            { kind: "select", name: "method", label: "Match", allLabel: "Any match", options: LEGAL_METHODS.map((m) => ({ value: m, label: METHOD_LABEL[m] ?? m })) },
            { kind: "select", name: "forum", label: "Forum", allLabel: "All forums", options: forums },
            { kind: "range", label: "Confidence (0–1)", min: 0, max: 1, step: 0.05 },
            { kind: "dates", label: "Order date" },
            { kind: "sort", options: [{ value: "default", label: "Confidence, then date" }, { value: "confidence", label: "Confidence" }, { value: "order_date", label: "Order date" }, { value: "fetched", label: "Fetched" }] },
          ]}
        />
        <BulkProvider pageIds={status === "pending" ? queue.rows.map((r) => r.id) : []}>
        {status === "pending" && (
          <BulkBar
            action={bulkLegalAction}
            noun="pending records"
            total={queue.total}
            filter={filter}
            decisions={[
              { decision: "approve", label: "Approve", past: "Approved", variant: "primary", allowAll: true,
                warning: "Pending rows are NAME candidates. Approving publishes each record on the promoter's public pages; check the confidence filter first.",
                irreversible: "Approved records become public immediately. Reverting means reviewing each record again." },
              { decision: "reject", label: "Reject", past: "Rejected", variant: "danger", allowAll: true, note: "required", noteLabel: "Why the matches are wrong" },
            ]}
          />
        )}
        {queue.rows.length === 0 ? (
          <EmptyState icon={status === "pending" ? Checks : Scales} title={status === "pending" ? "Nothing to review" : `No ${status} records`}>
            {status === "pending" ? "Run npm run legal:collect and npm run legal:match to refresh the automated lists." : null}
          </EmptyState>
        ) : (
          <ul className="space-y-3">
            {queue.rows.map((r) => (
              <li key={r.id} className="rounded-lg border border-line bg-surface p-4">
                <p className="flex flex-wrap items-center gap-2 text-sm">
                  {status === "pending" && <span className="-my-2 -ml-2"><RowSelect id={r.id} label={`${r.caseNo} for ${r.developerName ?? `promoter #${r.developerId}`}`} /></span>}
                  <Badge tone={r.matchMethod === "fuzzy_name" ? "indicative" : "verified"}>{METHOD_LABEL[r.matchMethod] ?? r.matchMethod} · {Math.round(r.matchConfidence * 100)}%</Badge>
                  <Badge tone="neutral">{FORUM_LABEL[r.forum] ?? r.forum}</Badge>
                  {r.sourceCode && <span className="text-xs text-ink-3">{SOURCE_SHORT_NAME[r.sourceCode] ?? r.sourceCode}{r.fetchedAt ? ` · fetched ${r.fetchedAt}` : ""}</span>}
                </p>
                <dl className="mt-2 grid gap-2 text-sm sm:grid-cols-2">
                  <div className="rounded-md bg-surface-2 p-2">
                    <dt className="text-xs font-semibold uppercase tracking-wide text-ink-2">Record says</dt>
                    <dd className="wrap-anywhere text-ink">{r.parties ?? "–"}</dd>
                    <dd className="text-ink-2">{r.caseType ?? ""}{r.orderDate ? ` · ${r.orderDate}` : ""}{r.status ? ` · ${r.status}` : ""} · {r.caseNo}</dd>
                  </div>
                  <div className="rounded-md bg-surface-2 p-2">
                    <dt className="text-xs font-semibold uppercase tracking-wide text-ink-2">Our promoter</dt>
                    <dd className="wrap-anywhere text-ink">
                      {r.developerSlug ? <Link href={`/admin/promoters/${r.developerId}`} className="font-medium underline underline-offset-2 hover:text-accent">{r.developerName}</Link> : r.developerName ?? "–"}
                      {r.reraId ? <span className="text-ink-2"> · project {r.reraId}</span> : null}
                    </dd>
                    <dd className="text-ink-2">#{r.developerId} · {r.projects} project(s){r.matchNote ? ` · ${r.matchNote}` : ""}</dd>
                  </div>
                </dl>
                {r.sourceUrl && (
                  <p className="mt-2 text-sm">
                    <a href={r.sourceUrl} target="_blank" rel="noopener nofollow" className="inline-flex items-center gap-1 font-medium text-accent underline underline-offset-2">
                      Open the source <ArrowSquareOut size={14} aria-hidden />
                    </a>
                  </p>
                )}
                {status === "pending" && <div className="mt-3 border-t border-line pt-3"><LegalReview id={r.id} label={r.developerName ?? `promoter #${r.developerId}`} /></div>}
              </li>
            ))}
          </ul>
        )}
        </BulkProvider>
        <Pager prev={page > 1 ? href(status, source, page - 1) : null} next={page < pages ? href(status, source, page + 1) : null} />
      </SectionCard>

      <JobPanel
        kinds={["legal.collect_match"]}
        user={user}
        title="Collect and match"
        description="npm run legal:collect (IBBI lists, ≥ 3 s between requests, robots.txt honoured, resumable) then legal:match, in the background. New name candidates appear in the queue above."
      />

      <SectionCard id="sources" title="Sources and access" description="Re-verified 2026-11-17 (robots.txt, terms, CAPTCHA/login). Details in docs/LEGAL_RECORDS.md.">
        <div className={tableWrapCls}>
          <table className={tableCls}>
            <caption className="sr-only">Legal sources and how each may be used</caption>
            <thead>
              <tr><th scope="col" className={thCls}>Source</th><th scope="col" className={thCls}>Access</th><th scope="col" className={thCls}>Crawl</th><th scope="col" className={thCls}>Notes</th></tr>
            </thead>
            <tbody className={tbodyCls}>
              {sources.map((s) => {
                const c = crawl.find((x) => x.source_code === s.code);
                return (
                  <tr key={s.code}>
                    <th scope="row" className={`${tdCls} text-left font-medium text-ink`}>{s.name}<div className="font-mono text-xs font-normal text-ink-3">{s.code}</div></th>
                    <td className={tdCls}><Badge tone={ACCESS_TONE[s.access] ?? "neutral"}>{s.access.replace(/_/g, " ")}</Badge></td>
                    <td className={`${tdCls} whitespace-nowrap text-xs text-ink-2`}>
                      {c ? <>{Number(c.n).toLocaleString("en-IN")} records<br />{c.completed_at ? `complete ${c.completed_at} UTC` : `in progress: page ${c.next_page}/${c.total_pages ?? "?"}`}</> : "–"}
                    </td>
                    <td className={`${tdCls} text-xs text-ink-2`}>{s.notes}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </SectionCard>
    </div>
  );
}
