import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, PageHeader, SectionCard } from "@/components/admin/Page";
import { FileStatusBadge } from "@/components/dossier/modules";
import { fmt2, fmtDate, scrub } from "@/components/dossier/primitives";
import { ArrowSquareOut } from "@/components/icons";
import { hasRole } from "@/lib/auth";
import { requireRole } from "@/lib/authz";
import { getFileDetail, type FieldView } from "@/lib/dd/queries";
import { recordLabel } from "@/lib/dd/source-record";
import { ApplyPanel, FieldReview, FileViewer } from "../SourceFileActions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Source file" };

const VSTATUS: Record<string, { tone: "verified" | "indicative" | "danger" | "neutral" | "info"; label: string }> = {
  verified: { tone: "verified", label: "Verified" }, unverified: { tone: "neutral", label: "Not yet verified" }, manual_review: { tone: "indicative", label: "Needs review" },
  conflict: { tone: "danger", label: "Conflict" }, rejected: { tone: "neutral", label: "Rejected" },
};
function VBadge({ s }: { s: string }) {
  const v = VSTATUS[s] ?? { tone: "neutral" as const, label: s };
  return <Badge tone={v.tone}>{v.label}</Badge>;
}

function Value({ f }: { f: FieldView }) {
  if (f.sensitive) return <span className="text-ink-3">{f.original}</span>;
  const orig = f.original == null || f.original === "" ? <span className="text-ink-3">(blank on the page)</span> : <span className="wrap-anywhere">{scrub(f.original)}</span>;
  return (
    <span className="block">
      {orig}
      {f.unit === "sqm" && f.normalized != null && (
        <span className="block text-xs tabular-nums text-ink-2">{fmt2(Number(f.normalized))} sq m · {f.sqft != null ? fmt2(f.sqft) : "—"} sq ft</span>
      )}
      {f.unit !== "sqm" && f.normalized != null && f.normalized !== f.original && <span className="block text-xs text-ink-2">normalised: {scrub(f.normalized)}{f.unit ? ` (${f.unit})` : ""}</span>}
      {f.note && <span className="block text-xs text-ink-3">{scrub(f.note)}</span>}
    </span>
  );
}

function FieldRow({ f, canReview, showSection }: { f: FieldView; canReview: boolean; showSection?: boolean }) {
  return (
    <li className="grid gap-x-3 gap-y-1 py-2.5 sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_auto]" data-field-id={f.id}>
      <div className="min-w-0">
        <p className="wrap-anywhere font-mono text-xs text-ink-2">{showSection ? f.fieldPath : f.fieldPath.replace(/^[^.]+\./, "")}</p>
        <p className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-ink-3">
          <span className="tabular-nums">{f.engine} · {Math.round(f.confidence * 100)}%</span>
        </p>
      </div>
      <div className="min-w-0 text-sm text-ink"><Value f={f} /></div>
      <div className="flex flex-col items-start gap-1 sm:items-end">
        <VBadge s={f.status} />
        {f.verifiedBy && <span className="text-[11px] text-ink-3">{f.status} by {f.verifiedBy}{f.verifiedAt ? `, ${fmtDate(f.verifiedAt)}` : ""}</span>}
        {!f.sensitive && <FieldReview fieldId={f.id} status={f.status} canReview={canReview} />}
      </div>
    </li>
  );
}

export default async function SourceFilePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireRole("agent");
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) notFound();
  const d = await getFileDetail(id);
  if (!d) notFound();
  const canReview = hasRole(user, "editor");
  const isAdmin = hasRole(user, "admin");
  const { file } = d;

  // Latest reading per field path for the section view (older engines' readings stay listed under "All readings").
  const sections = new Map<string, FieldView[]>();
  for (const f of d.fields) {
    if (f.section === "image") continue;
    sections.set(f.section, [...(sections.get(f.section) ?? []), f]);
  }
  const discrepancies = d.fields.filter((f) => f.section !== "image" && (f.status === "manual_review" || f.status === "conflict"));
  const isImage = file.kind === "image";
  const openConflicts = d.conflicts.filter((c) => c.resolution == null);

  return (
    <div className="space-y-6">
      <PageHeader
        back={{ href: "/admin/source-files", label: "Source files" }}
        title={<span className="wrap-anywhere">{recordLabel(file.id, file.relatedReraId, file.projectName)}</span>}
        description={<>{file.kind} · {(file.bytes / 1024 / 1024).toFixed(1)} MB · first seen {fmtDate(file.firstSeen) ?? "—"} · processed {fmtDate(file.processedAt) ?? "not yet"}</>}
        actions={<a href={file.originalUrl} target="_blank" rel="noopener" className="inline-flex items-center gap-1 text-sm font-medium text-accent underline underline-offset-2">Open evidence<ArrowSquareOut size={16} aria-hidden /><span className="sr-only"> (opens in a new tab)</span></a>}
      >
        <p className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          <FileStatusBadge status={file.status} />
          {file.needsRecapture && <Badge tone="danger">Needs re-assessment</Badge>}
          {file.duplicateOf && <Badge>Duplicate of record <Link href={`/admin/source-files/${file.duplicateOf}`} className="underline">#{file.duplicateOf}</Link></Badge>}
          {file.relatedReraId ? <span className="font-mono text-ink-2">{file.relatedReraId}</span> : <Badge tone="indicative">Registration not identified</Badge>}
          {file.projectSlug && <Link href={`/projects/${file.projectSlug}`} className="text-accent underline underline-offset-2">{file.projectName}</Link>}
          {file.relatedReraId && <Link href={`/admin/rera/${file.relatedReraId}/checks`} className="text-accent underline underline-offset-2">Manual checks</Link>}
        </p>
        {file.needsRecapture && file.recaptureReason && <p className="mt-2 text-sm text-danger">Re-assessment needed: {scrub(file.recaptureReason)}</p>}
        {file.error && <p className="mt-2 text-sm text-danger">{scrub(file.error)}</p>}
      </PageHeader>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <div className="lg:sticky lg:top-20 lg:self-start">
          {isImage ? (
            <FileViewer src={file.originalUrl} alt={`Evidence for ${recordLabel(file.id, file.relatedReraId, file.projectName)}`} />
          ) : (
            <p className="rounded-lg border border-dashed border-line-strong bg-surface p-4 text-sm text-ink-2">
              Not an image. <a href={file.originalUrl} className="text-accent underline">Open the evidence</a>.
            </p>
          )}
        </div>

        <div className="min-w-0 space-y-6">
          <SectionCard id="discrepancies" title={`Review discrepancies (${discrepancies.length})`} description="Fields the second reader could not confirm, or that differ between readings. Compare each with the evidence image, then verify or reject.">
            {discrepancies.length ? (
              <ul className="divide-y divide-line">{discrepancies.map((f) => <FieldRow key={`d${f.id}`} f={f} canReview={canReview} showSection />)}</ul>
            ) : <p className="text-sm text-ink-2">No field needs review in this file.</p>}
          </SectionCard>

          <SectionCard id="fields" title="Extracted fields" description="Grouped by page section. Values are verbatim as read; the original is never edited.">
            {sections.size === 0 ? <p className="text-sm text-ink-2">Nothing has been extracted from this file yet.</p> : (
              <div className="space-y-2">
                {[...sections.entries()].map(([sec, fields], i) => (
                  <details key={sec} open={i < 3} className="group rounded-md border border-line">
                    <summary className="tap flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 [&::-webkit-details-marker]:hidden">
                      <span className="font-mono text-sm font-semibold text-ink">{sec}</span>
                      <span className="flex items-center gap-1.5 text-xs text-ink-2">
                        {fields.length} field{fields.length === 1 ? "" : "s"}
                        {fields.some((f) => f.status === "manual_review" || f.status === "conflict") && <Badge tone="indicative">review</Badge>}
                      </span>
                    </summary>
                    <ul className="divide-y divide-line border-t border-line px-3">{fields.map((f) => <FieldRow key={f.id} f={f} canReview={canReview} />)}</ul>
                  </details>
                ))}
              </div>
            )}
          </SectionCard>

          <SectionCard id="ocr" title="OCR / extracted text">
            {d.ocrText ? (
              <details>
                <summary className="tap cursor-pointer text-sm font-medium text-ink">Show OCR text ({d.ocrEngine})</summary>
                <pre tabIndex={0} className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap rounded-md bg-surface-2 p-3 text-xs text-ink">{d.ocrText}</pre>
              </details>
            ) : (
              <p className="text-sm text-ink-2">
                No OCR text is stored for this record. Its values were transcribed by {[...new Set(d.extractions.map((e) => e.engine))].join(" and ") || "no engine yet"} and are listed field by field above.
              </p>
            )}
            {d.extractions.length > 0 && (
              <ul className="mt-2 space-y-1 text-xs text-ink-2">
                {d.extractions.map((e) => (
                  <li key={e.id}>Reading #{e.id}: {e.engine} {e.engineVersion} · {e.status} · {e.unreadableCount} unreadable{e.registrationNo ? ` · ${e.registrationNo}` : ""} · {fmtDate(e.createdAt)}{e.error ? ` · ${scrub(e.error)}` : ""}</li>
                ))}
              </ul>
            )}
          </SectionCard>

          <SectionCard id="conflicts" title={`Conflicts for this registration (${openConflicts.length} open)`} description="Both values are kept until someone resolves the conflict.">
            {d.conflicts.length ? (
              <ul className="divide-y divide-line text-sm">
                {d.conflicts.map((c) => (
                  <li key={c.id} className="py-2">
                    <p className="wrap-anywhere font-mono text-xs text-ink-2">{c.entity}.{c.field}</p>
                    <p className="wrap-anywhere"><span className="text-ink-2">{scrub(c.sourceA)}:</span> {scrub(c.valueA) ?? "—"}</p>
                    <p className="wrap-anywhere"><span className="text-ink-2">{scrub(c.sourceB)}:</span> {scrub(c.valueB) ?? "—"}</p>
                    <p className="mt-0.5">{c.resolution ? <Badge tone="verified">Resolved: {c.resolution}</Badge> : <Badge tone="indicative">Open</Badge>}</p>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-ink-2">No conflicts logged{file.relatedReraId ? ` for ${file.relatedReraId}` : ""}.</p>}
          </SectionCard>

          {file.relatedReraId && (
            <SectionCard id="apply" title="Apply to project" description="Merges this registration's verified and unverified source-file values into the project (rera_* tables), with provenance and an audit entry per change. Preview first.">
              {isAdmin ? <ApplyPanel reraId={file.relatedReraId} /> : <p className="text-sm text-ink-2">Admins only.</p>}
            </SectionCard>
          )}
        </div>
      </div>
    </div>
  );
}
