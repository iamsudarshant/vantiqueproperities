import Link from "next/link";
import { BulkBar, BulkProvider, RowSelect } from "@/components/admin/BulkBar";
import { JobPanel } from "@/components/admin/JobPanel";
import { Badge, PageHeader, Pager, SectionCard, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { Stat } from "@/components/admin/Stat";
import { TableFilters } from "@/components/admin/TableFilters";
import { FileStatusBadge } from "@/components/dossier/modules";
import { fmtDate, scrub } from "@/components/dossier/primitives";
import { recordLabel } from "@/lib/dd/source-record";
import { CheckCircle, Copy, FileImage, Files, Warning, WarningCircle, XCircle } from "@/components/icons";
import { EmptyState } from "@/components/ui";
import { filterHref, filterParams, parseFilters } from "@/lib/admin-filters";
import { hasRole } from "@/lib/auth";
import { requireRole } from "@/lib/authz";
import { getSourceFilesSummary, listSourceFiles, SOURCE_FILE_STATUSES } from "@/lib/dd/queries";
import type { JobKind } from "@/lib/jobs/kinds";
import { bulkReprocessAction } from "./actions";
import { ReprocessFailedButton } from "./SourceFileActions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Source files" };

const PER_PAGE = 50;
const KINDS = ["image", "pdf", "document", "spreadsheet", "text", "archive", "other"] as const;
const VERIFICATION = ["verified", "unverified", "manual_review", "conflict"] as const;
const SORTS = ["name", "status", "processed", "rera", "id"] as const;
const STATUS_LABEL: Record<string, string> = {
  new: "Not processed", processed: "Processed", failed: "Failed", manual_review: "Manual verification", duplicate: "Duplicate", skipped: "Skipped", missing: "Missing",
};
const DD_KINDS: JobKind[] = ["dd.discovery", "dd.image_analysis", "dd.document_analysis", "dd.consolidation", "dd.discrepancies", "dd.research", "dd.verification", "dd.apply", "dd.risk", "dd.report", "dd.all"];

const sourceFileSpec = {
  q: true,
  selects: { status: SOURCE_FILE_STATUSES, kind: KINDS, verification: VERIFICATION, recapture: ["yes", "no"] as const },
  sorts: SORTS,
  defaultDir: "asc" as const,
};

export default async function SourceFilesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireRole("agent");
  const f = parseFilters(await searchParams, sourceFileSpec);
  const [summary, list] = await Promise.all([
    getSourceFilesSummary(),
    listSourceFiles({
      q: f.q || null, status: f.sel.status, kind: f.sel.kind, verification: f.sel.verification as (typeof VERIFICATION)[number] | null,
      needsRecapture: f.sel.recapture == null ? null : f.sel.recapture === "yes",
      sort: f.sort as (typeof SORTS)[number], dir: f.dir, page: f.page, perPage: PER_PAGE,
    }),
  ]);
  const isAdmin = hasRole(user, "admin");
  const filter = filterParams(f);
  const pages = Math.max(1, Math.ceil(list.total / PER_PAGE));
  const stat = (label: string, value: number, hint?: string, href?: string) => (
    href ? <Link key={label} href={href} className="rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent [&>div]:transition-shadow [&>div]:hover:shadow-sm">{<Stat label={label} value={value} hint={hint} />}</Link> : <Stat key={label} label={label} value={value} hint={hint} />
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Source files"
        description="Evidence records from the manual assessment of the MahaRERA official website (18/11/2026): what was read from each record and its verification state. Records are never changed; values reach a project only through Apply to project."
      />

      <section aria-label="Counters" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {stat("Total files", summary.total)}
        {stat("Images", summary.images, undefined, "/admin/source-files?kind=image")}
        {stat("Documents", summary.documents, "PDF, Office, text")}
        {stat("Processed", summary.processed, undefined, "/admin/source-files?status=processed")}
        {stat("Failed", summary.failed, undefined, "/admin/source-files?status=failed")}
        {stat("Manual verification", summary.manualVerification, undefined, "/admin/source-files?status=manual_review")}
        {stat("Duplicates", summary.duplicates, undefined, "/admin/source-files?status=duplicate")}
        {stat("Open conflicts", summary.conflicts, "Both values kept", "/admin/source-files?verification=conflict")}
        {stat("Needs re-assessment", summary.needsRecapture, undefined, "/admin/source-files?recapture=yes")}
        {stat("Not processed", summary.unprocessed, summary.missing ? `${summary.missing} missing from disk` : undefined, "/admin/source-files?status=new")}
      </section>

      <SectionCard id="files" title="Files" description="Filter by status, type or verification. Open a file to compare the original image with the extracted fields.">
        <TableFilters
          label="Filter source files"
          values={filter}
          resultLabel={`${list.total.toLocaleString("en-IN")} file(s) match`}
          fields={[
            { kind: "search", label: "Search", placeholder: "RERA ID or project" },
            { kind: "select", name: "status", label: "Status", allLabel: "Any status", options: SOURCE_FILE_STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] ?? s })) },
            { kind: "select", name: "kind", label: "Type", allLabel: "Any type", options: KINDS.map((k) => ({ value: k, label: k[0].toUpperCase() + k.slice(1) })) },
            { kind: "select", name: "verification", label: "Has fields", allLabel: "Any verification", options: [
              { value: "manual_review", label: "Needing manual review" }, { value: "conflict", label: "In conflict" }, { value: "unverified", label: "Not yet verified" }, { value: "verified", label: "Verified" },
            ] },
            { kind: "select", name: "recapture", label: "Re-assessment", allLabel: "Any", options: [{ value: "yes", label: "Needs re-assessment" }, { value: "no", label: "No re-assessment needed" }] },
            { kind: "sort", options: [{ value: "name", label: "Name" }, { value: "status", label: "Status" }, { value: "processed", label: "Processed at" }, { value: "rera", label: "Registration" }, { value: "id", label: "File #" }] },
          ]}
        />
        <BulkProvider pageIds={isAdmin ? list.rows.map((r) => r.id) : []}>
          {isAdmin && (
            <BulkBar
              action={bulkReprocessAction}
              noun="files"
              total={list.total}
              filter={filter}
              decisions={[{
                decision: "reprocess", label: "Reprocess", past: "Queued", variant: "primary",
                warning: "Starts one background job (image analysis) for the selected files. Earlier readings are kept; nothing is applied to projects until Apply to project.",
              }]}
            />
          )}
          {list.rows.length === 0 ? (
            <EmptyState icon={Files} title="No files match">Run the discovery stage below to inventory new records.</EmptyState>
          ) : (
            <div className={tableWrapCls} role="group" aria-label="Source files table" tabIndex={0}>
              <table className={tableCls}>
                <caption className="sr-only">Source files</caption>
                <thead>
                  <tr>
                    {isAdmin && <th scope="col" className={`${thCls} w-12`}><span className="sr-only">Select</span></th>}
                    <th scope="col" className={thCls}>Assessment record</th>
                    <th scope="col" className={thCls}>Type</th>
                    <th scope="col" className={thCls}>Status</th>
                    <th scope="col" className={thCls}>Project / registration</th>
                    <th scope="col" className={thCls}>Verification</th>
                    <th scope="col" className={thCls}>Processed</th>
                  </tr>
                </thead>
                <tbody className={tbodyCls}>
                  {list.rows.map((r) => (
                    <tr key={r.id} data-file-id={r.id}>
                      {isAdmin && <td className={tdCls}><RowSelect id={r.id} label={recordLabel(r.id, r.relatedReraId, r.projectName)} /></td>}
                      <td className={`${tdCls} max-w-[22rem]`}>
                        <Link href={`/admin/source-files/${r.id}`} className="wrap-anywhere font-medium text-accent underline decoration-accent/40 underline-offset-2 hover:text-accent-strong">{recordLabel(r.id, r.relatedReraId, r.projectName)}</Link>
                        {r.needsRecapture && <span className="mt-1 block"><Badge tone="danger" title={scrub(r.recaptureReason) ?? undefined}>Needs re-assessment</Badge></span>}
                        {r.duplicateOf && <span className="block text-xs text-ink-3">Duplicate of record <Link href={`/admin/source-files/${r.duplicateOf}`} className="underline">#{r.duplicateOf}</Link></span>}
                      </td>
                      <td className={`${tdCls} whitespace-nowrap`}>{r.kind}<span className="block text-xs text-ink-3">{(r.bytes / 1024 / 1024).toFixed(1)} MB</span></td>
                      <td className={tdCls}><FileStatusBadge status={r.status} />{r.error && <span className="mt-1 block max-w-[14rem] text-xs text-danger">{scrub(r.error)}</span>}</td>
                      <td className={tdCls}>
                        {r.projectSlug ? <Link href={`/projects/${r.projectSlug}`} className="text-ink underline decoration-line-strong underline-offset-2 hover:text-accent">{r.projectName}</Link> : <span className="text-ink-3">{r.relatedReraId ? "No project linked" : "Unknown"}</span>}
                        {r.relatedReraId && <span className="block font-mono text-xs text-ink-2">{r.relatedReraId}</span>}
                      </td>
                      <td className={tdCls}>
                        <span className="flex flex-wrap gap-1">
                          <Badge tone="verified">{r.verification.verified} verified</Badge>
                          {r.verification.manualReview > 0 && <Badge tone="indicative">{r.verification.manualReview} review</Badge>}
                          {r.verification.conflict > 0 && <Badge tone="danger">{r.verification.conflict} conflict</Badge>}
                          <Badge>{r.verification.unverified} unverified</Badge>
                        </span>
                      </td>
                      <td className={`${tdCls} whitespace-nowrap`}>{fmtDate(r.processedAt) ?? <span className="text-ink-3">Not yet</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </BulkProvider>
        <Pager
          prev={f.page > 1 ? filterHref("/admin/source-files", f, { page: f.page - 1 }) : null}
          next={f.page < pages ? filterHref("/admin/source-files", f, { page: f.page + 1 }) : null}
          prevLabel={`Previous (page ${f.page - 1})`}
          nextLabel={`Next (page ${f.page + 1} of ${pages})`}
        />
      </SectionCard>

      <SectionCard id="discrepancies" title="Review discrepancies" description="Files with fields needing manual review or in conflict between readings. Open each file to verify or reject field by field.">
        <ul className="flex flex-wrap gap-2 text-sm">
          <li><Link className="inline-flex items-center gap-1.5 rounded-md border border-line-strong/80 bg-surface px-3 py-2 font-medium text-ink shadow-xs hover:border-accent/60" href="/admin/source-files?verification=manual_review"><WarningCircle size={16} aria-hidden className="text-indicative" />Fields needing review</Link></li>
          <li><Link className="inline-flex items-center gap-1.5 rounded-md border border-line-strong/80 bg-surface px-3 py-2 font-medium text-ink shadow-xs hover:border-accent/60" href="/admin/source-files?verification=conflict"><XCircle size={16} aria-hidden className="text-danger" />Fields in conflict</Link></li>
          <li><Link className="inline-flex items-center gap-1.5 rounded-md border border-line-strong/80 bg-surface px-3 py-2 font-medium text-ink shadow-xs hover:border-accent/60" href="/admin/source-files?recapture=yes"><Warning size={16} aria-hidden className="text-indicative" />Needs re-assessment</Link></li>
          <li><Link className="inline-flex items-center gap-1.5 rounded-md border border-line-strong/80 bg-surface px-3 py-2 font-medium text-ink shadow-xs hover:border-accent/60" href="/admin/source-files?status=duplicate"><Copy size={16} aria-hidden className="text-ink-3" />Duplicates</Link></li>
          <li><Link className="inline-flex items-center gap-1.5 rounded-md border border-line-strong/80 bg-surface px-3 py-2 font-medium text-ink shadow-xs hover:border-accent/60" href="/admin/source-files?verification=verified"><CheckCircle size={16} aria-hidden className="text-verified" />With verified fields</Link></li>
        </ul>
      </SectionCard>

      <SectionCard id="reprocess" title="Reprocess" description="Rescans are idempotent: unchanged files keep their id and readings.">
        <div className="flex flex-wrap items-center gap-3">
          <ReprocessFailedButton canRun={isAdmin} failed={summary.failed} />
          <span className="inline-flex items-center gap-1.5 text-sm text-ink-2"><FileImage size={16} aria-hidden />{summary.failed.toLocaleString("en-IN")} failed file(s)</span>
        </div>
      </SectionCard>

      <JobPanel
        user={user}
        kinds={DD_KINDS}
        title="Due-diligence pipeline"
        description="Stage 1 rescans /projects; stages 2–10 read, consolidate, verify, apply and assess. Each stage runs as a background job with progress on the Jobs page. Admins only."
      />
    </div>
  );
}
