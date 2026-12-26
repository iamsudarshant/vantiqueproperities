import Link from "next/link";
import { Badge, PageHeader, Pager, SectionCard, SegmentLinks } from "@/components/admin/Page";
import { ArrowSquareOut, Checks, MapPin, Scales, Warning } from "@/components/icons";
import { EmptyState } from "@/components/ui";
import { requireRole } from "@/lib/authz";
import { displayName } from "@/lib/format";
import { listPendingLitigation } from "@/lib/sources/litigation";
import { conflictCounts, conflictSources, listOpenConflicts, type ConflictRow } from "@/lib/sources/review";
import { ConflictResolve, LitigationReview } from "./ReviewForms";
import { BulkBar, BulkProvider, RowSelect } from "@/components/admin/BulkBar";
import { TableFilters, type FilterField } from "@/components/admin/TableFilters";
import { filterHref, filterParams, parseFilters } from "@/lib/admin-filters";
import { bulkConflictsAction, bulkLitigationAction } from "./actions";
import { conflictFilter, LIT_FORUMS, LIT_METHODS, litFilter, reviewSpec, tabOf } from "./filters";

export const dynamic = "force-dynamic";
export const metadata = { title: "Review queue" };

type Tab = "litigation" | "conflicts" | "location";
const PER_PAGE = 50;

const FORUM_LABEL: Record<string, string> = {
  maharera_complaint: "MahaRERA complaint", maharera_appeal: "MahaRERA appeal", ecourts_district: "District court",
  high_court: "Bombay High Court", nclt: "NCLT", ibbi: "IBBI", consumer_commission: "Consumer commission",
};
const METHOD_LABEL: Record<string, string> = {
  rera_no: "RERA number", cin_or_name_address: "CIN / name + address", legal_name: "exact legal name", fuzzy_name: "similar name", manual: "manual",
};

function ProjectRef({ c }: { c: ConflictRow }) {
  const label = c.projectName ? `${c.entityId} · ${displayName(c.projectName)}` : `${c.entity} ${c.entityId}`;
  return c.projectId ? (
    <Link href={`/admin/projects/${c.projectId}`} className="font-semibold text-ink underline decoration-line-strong underline-offset-2 hover:text-accent">{label}</Link>
  ) : (
    <span className="font-semibold text-ink">{label}</span>
  );
}

function ConflictList({ rows, location }: { rows: ConflictRow[]; location: boolean }) {
  return (
    <ul className="space-y-3">
      {rows.map((c) => (
        <li key={c.id} className="rounded-lg border border-line bg-surface p-4">
          <p className="flex flex-wrap items-center gap-2">
            <span className="-my-2 -ml-2"><RowSelect id={c.id} label={`conflict #${c.id} (${c.entityId} ${c.field})`} /></span>
            <Badge tone={location ? "danger" : "indicative"}>{location ? "Location" : c.field}</Badge>
            <ProjectRef c={c} />
            <span className="text-xs text-ink-3">logged {c.createdAt} UTC</span>
          </p>
          <dl className="mt-2 grid gap-2 text-sm sm:grid-cols-2">
            <div className="rounded-md bg-surface-2 p-2">
              <dt className="text-xs font-semibold uppercase tracking-wide text-ink-2">{location ? "Expected" : "MahaRERA"} <span className="font-normal normal-case">({c.sourceA})</span></dt>
              <dd className="wrap-anywhere text-ink">{c.valueA ?? "–"}</dd>
            </div>
            <div className="rounded-md bg-surface-2 p-2">
              <dt className="text-xs font-semibold uppercase tracking-wide text-ink-2">{location ? "Coordinates" : "Other source"} <span className="font-normal normal-case">({c.sourceB})</span></dt>
              <dd className="wrap-anywhere text-ink">{c.valueB ?? "–"}</dd>
            </div>
          </dl>
          <div className="mt-3 border-t border-line pt-3"><ConflictResolve conflictId={c.id} location={location} /></div>
        </li>
      ))}
    </ul>
  );
}

export default async function ReviewPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireRole("editor");
  const sources = await conflictSources();
  const f = parseFilters(await searchParams, reviewSpec(sources));
  const tab: Tab = tabOf(f);
  const page = f.page;

  const [counts, litTotal] = await Promise.all([conflictCounts(), listPendingLitigation(1, 1).then((r) => r.total)]);
  // Switching tabs starts with clean filters; pagination keeps them.
  const href = (t: Tab, p = 1) => (t === tab ? filterHref("/admin/review", f, { tab: t, page: p }) : `/admin/review?tab=${t}`);
  const filter = filterParams(f);
  let pageIds: number[] = [];

  let body: React.ReactNode;
  let total = 0;
  if (tab === "litigation") {
    const lit = await listPendingLitigation(page, PER_PAGE, litFilter(f));
    total = lit.total;
    pageIds = lit.rows.map((l) => l.id);
    body = lit.rows.length === 0 ? (
      <EmptyState icon={Checks} title="No litigation matches to review">Matches below 0.7 confidence appear here after a litigation import.</EmptyState>
    ) : (
      <ul className="space-y-3">
        {lit.rows.map((l) => {
          const target = [l.reraId && `${l.reraId}${l.projectName ? ` · ${displayName(l.projectName)}` : ""}`, l.developerName && displayName(l.developerName)].filter(Boolean).join(" · ");
          return (
            <li key={l.id} className="rounded-lg border border-line bg-surface p-4">
              <p className="flex flex-wrap items-center gap-2">
                <span className="-my-2 -ml-2"><RowSelect id={l.id} label={`case ${l.caseNo}`} /></span>
                <Badge tone="info">{FORUM_LABEL[l.forum] ?? l.forum}</Badge>
                <span className="font-semibold text-ink">{l.caseNo}</span>
                <Badge tone="indicative">{l.matchConfidence.toFixed(2)} · {METHOD_LABEL[l.matchMethod] ?? l.matchMethod}</Badge>
              </p>
              <p className="mt-1 text-sm text-ink">Matched to: {target || "–"}</p>
              {l.parties && <p className="mt-1 text-sm text-ink-2 wrap-anywhere"><span className="font-medium">Parties:</span> {l.parties}</p>}
              <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-3">
                {l.filingDate && <span>Filed {l.filingDate}</span>}
                {l.status && <span>Status: {l.status}</span>}
                {l.nextDate && <span>Next hearing {l.nextDate}</span>}
                {l.sourceUrl ? (
                  <a href={l.sourceUrl} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-accent underline">
                    Source<ArrowSquareOut size={14} aria-hidden />
                  </a>
                ) : <span>No source link</span>}
              </p>
              <div className="mt-3 border-t border-line pt-3"><LitigationReview litigationId={l.id} label={target || l.caseNo} /></div>
            </li>
          );
        })}
      </ul>
    );
  } else {
    const location = tab === "location";
    const cf = await listOpenConflicts(location ? "location" : "other", page, PER_PAGE, conflictFilter(f));
    total = cf.total;
    pageIds = cf.rows.map((c) => c.id);
    body = cf.rows.length === 0 ? (
      <EmptyState icon={Checks} title={location ? "No location flags" : "No open conflicts"}>
        {location ? "Coordinates outside the filed district or pincode district appear here after a location-context run." : "Disagreements between MahaRERA and other sources appear here."}
      </EmptyState>
    ) : (
      <ConflictList rows={cf.rows} location={location} />
    );
  }
  const pages = Math.ceil(total / PER_PAGE);
  const dates: FilterField = { kind: "dates", label: "Logged" };
  const fields: FilterField[] = tab === "litigation"
    ? [
        { kind: "search", label: "Search", placeholder: "Case no., parties, RERA ID, promoter" },
        { kind: "select", name: "method", label: "Match", allLabel: "Any", options: LIT_METHODS.map((m) => ({ value: m, label: METHOD_LABEL[m] ?? m })) },
        { kind: "select", name: "forum", label: "Forum", allLabel: "All forums", options: LIT_FORUMS.map((x) => ({ value: x, label: FORUM_LABEL[x] ?? x })) },
        { kind: "range", label: "Confidence (0–1)", min: 0, max: 1, step: 0.05 },
        dates,
      ]
    : [
        { kind: "search", label: "Search", placeholder: "RERA ID, field, values, project" },
        { kind: "select", name: "source", label: "Other source", allLabel: "All sources", options: sources.map((x) => ({ value: x, label: x })) },
        dates,
      ];

  const meta: Record<Tab, { title: string; description: string }> = {
    litigation: {
      title: "Litigation matches below 0.7",
      description: "Similar-name matches (0.4) and anything a rule capped for review. Accept only when the parties and the source show the same legal entity; a person's name alone is never enough.",
    },
    conflicts: {
      title: "Open conflicts",
      description: "Values from licensed feeds or other sources that disagree with MahaRERA. The registry value stays in place whatever you choose; the resolution records the decision.",
    },
    location: {
      title: "Location validation flags",
      description: "Coordinates that fall outside the district filed with MahaRERA or the pincode's district. Fix the pin in Location review, then resolve the flag.",
    },
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Review queue" description="Manual decisions for litigation matches, source conflicts and location checks. Every decision is recorded in the audit log." />
      <SegmentLinks
        label="Queue"
        items={[
          { href: href("litigation"), label: <><Scales size={16} aria-hidden />Litigation</>, active: tab === "litigation", count: litTotal },
          { href: href("conflicts"), label: <><Warning size={16} aria-hidden />Conflicts</>, active: tab === "conflicts", count: counts.other },
          { href: href("location"), label: <><MapPin size={16} aria-hidden />Location</>, active: tab === "location", count: counts.location },
        ]}
      />
      <SectionCard title={meta[tab].title} description={meta[tab].description}>
        <TableFilters label={`Filter ${tab}`} values={filter} keep={{ tab }} resultLabel={`${total.toLocaleString("en-IN")} open item(s) match`} fields={fields} />
        <BulkProvider pageIds={pageIds}>
          {tab === "litigation" ? (
            <BulkBar
              action={bulkLitigationAction}
              noun="litigation matches"
              total={total}
              filter={filter}
              decisions={[
                { decision: "accept", label: "Accept", past: "Accepted", variant: "primary", allowAll: true,
                  warning: "These are matches below 0.7 confidence (similar names). A person's name alone is never enough; narrow the filter first.",
                  irreversible: "Accepted cases are attached to the project/promoter. Reverting means reviewing each case again." },
                { decision: "reject", label: "Reject", past: "Rejected", variant: "danger", allowAll: true, note: "required", noteLabel: "Why the matches are rejected" },
              ]}
            />
          ) : (
            <BulkBar
              action={bulkConflictsAction}
              noun={tab === "location" ? "location flags" : "conflicts"}
              total={total}
              filter={filter}
              decisions={[
                { decision: "maharera_wins", label: tab === "location" ? "Resolve (filed district wins)" : "Resolve (MahaRERA wins)", past: "Resolved", variant: "primary", allowAll: true,
                  irreversible: "Resolved conflicts leave the queue; the registry value stays in place." },
                { decision: "dismissed", label: "Dismiss", past: "Dismissed", variant: "danger", allowAll: true, note: "required", noteLabel: "Why these are not real conflicts" },
              ]}
            />
          )}
          {body}
        </BulkProvider>
        <Pager prev={page > 1 ? href(tab, page - 1) : null} next={page < pages ? href(tab, page + 1) : null} />
      </SectionCard>
    </div>
  );
}
