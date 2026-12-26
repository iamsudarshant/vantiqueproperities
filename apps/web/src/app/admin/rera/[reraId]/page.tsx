import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, PageHeader, SectionCard, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { ArrowSquareOut, Buildings, FilePdf, Info, MapPin, Warning } from "@/components/icons";
import { btn, StatusChip } from "@/components/ui";
import { requireRole } from "@/lib/authz";
import { formatInr } from "@/lib/format";
import { getReraProfile, MAHARERA_PORTAL_URL, profileIssues, type ReraProfile } from "@/lib/rera-profile/core";
import { DOC_CATEGORIES, DOC_CATEGORY_LABEL } from "@/lib/rera-profile/documents";
import { normalizeReraId, sqmToSqft, utcSqlToIst } from "@/lib/rera-profile/validate";
import { ManualChecksPanel } from "@/components/admin/ManualChecks";
import { getManualChecks } from "@/lib/dd/manual-checks";
import { DetailsForm, DocumentForm, RemoveDocument, RowsEditor } from "../CaptureForms";
import { ROW_SECTIONS_CONFIG, type RowSectionKey } from "../fields";

export const dynamic = "force-dynamic";

const SECTIONS = [
  ["compare", "Registry comparison"],
  ["details", "Project details"],
  ["buildings", "Buildings"],
  ["unitTypes", "Unit types"],
  ["parking", "Parking"],
  ["professionals", "Professionals"],
  ["agents", "Agents"],
  ["documents", "Documents"],
  ["conflicts", "Conflicts & history"],
  ["manual-checks", "Manual checks"],
] as const;

const ENTITY_FOR: Record<RowSectionKey, string> = {
  buildings: "rera_buildings", unitTypes: "rera_unit_types", parking: "rera_parking", professionals: "rera_professionals", agents: "rera_agents",
};

const isUrl = (s: string | null | undefined) => !!s && /^https?:\/\//i.test(s);
const ist = (s: string | null | undefined) => utcSqlToIst(s)?.replace("T", " ").slice(0, 16) ?? "";

function LastCaptured({ p, entity }: { p: ReraProfile; entity: string }) {
  const s = p.sectionSource[entity];
  if (!s) return <p className="text-sm text-ink-3">Not captured yet.</p>;
  return (
    <p className="text-sm text-ink-2">
      Last captured from <span className="font-medium text-ink">{s.source_name ?? "unknown source"}</span> on{" "}
      <span className="tabular-nums">{ist(s.retrieved_at)} IST</span>
      {s.confidence_score != null && <> · confidence <span className="tabular-nums">{s.confidence_score.toFixed(2)}</span></>}
      {s.source_ref && (
        <>
          {" · "}
          {isUrl(s.source_ref) ? (
            <a href={s.source_ref} target="_blank" rel="noopener noreferrer" className="wrap-anywhere text-accent underline">source page<span className="sr-only"> (opens in a new tab)</span></a>
          ) : (
            <span className="wrap-anywhere">{s.source_ref}</span>
          )}
        </>
      )}
    </p>
  );
}

function Cmp({ a, b }: { a: string | number | null | undefined; b: string | number | null | undefined }) {
  if (b == null || b === "") return <Badge>Not captured</Badge>;
  if (a == null || a === "") return <Badge tone="info">Only on MahaRERA</Badge>;
  return String(a) === String(b) ? <Badge tone="verified">Match</Badge> : <Badge tone="indicative">Differs (MahaRERA wins)</Badge>;
}

export default async function ReraCapturePage({ params }: { params: Promise<{ reraId: string }> }) {
  await requireRole("editor");
  const reraId = normalizeReraId(decodeURIComponent((await params).reraId));
  if (!reraId) notFound();
  const [p, checks] = await Promise.all([getReraProfile(reraId), getManualChecks(reraId).catch(() => null)]);
  if (!p) notFound();
  const reg = p.registration;
  const d = p.details ?? {};
  const issues = profileIssues(p);
  const buildingTotal = p.buildings.length && p.buildings.every((b) => b.total_units != null) ? p.buildings.reduce((s, b) => s + Number(b.total_units), 0) : null;
  const dateStr = (v: unknown) => (v == null ? null : String(v).slice(0, 10));
  const area = (v: unknown) => (v == null ? "Not captured" : `${Number(v).toLocaleString("en-IN")} sq m (${sqmToSqft(Number(v))?.toLocaleString("en-IN")} sq ft)`);

  const compareRows: [string, string | number | null, string | number | null][] = [
    ["Original completion", dateStr(reg.original_completion), dateStr(d.original_completion)],
    ["Proposed / revised completion", dateStr(reg.proposed_completion), dateStr(d.revised_completion)],
    ["Total units (sum of buildings)", reg.total_units, buildingTotal],
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        back={{ href: "/admin/rera", label: "RERA capture" }}
        title={reg.registered_name}
        actions={
          <a href={MAHARERA_PORTAL_URL} target="_blank" rel="noopener noreferrer" className={btn({ variant: "secondary" })}>
            <ArrowSquareOut size={20} aria-hidden />Open MahaRERA portal<span className="sr-only"> (opens in a new tab)</span>
          </a>
        }
      >
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-ink-2">
          <span className="font-mono font-medium text-ink">{reg.rera_id}</span>
          <StatusChip status={reg.status} />
          <span>{[reg.raw_taluka, reg.raw_district].filter(Boolean).join(", ")}{reg.pincode ? ` ${reg.pincode}` : ""}</span>
          {reg.project_id && (
            <Link href={`/admin/projects/${reg.project_id}`} className="inline-flex items-center gap-1 font-medium text-accent underline">
              <Buildings size={16} aria-hidden />Project editor
            </Link>
          )}
        </div>
        <p className="mt-2 flex items-start gap-1.5 text-xs text-ink-3">
          <Info size={14} aria-hidden className="mt-0.5 shrink-0" />
          On the portal, search “{reg.rera_id}” and open the project. Automated extraction is not allowed (no public API, no CAPTCHA bypass).
        </p>
      </PageHeader>

      {(issues.errors.length > 0 || issues.warnings.length > 0) && (
        <div role="region" aria-label="Data checks" className="rounded-lg border border-indicative/30 bg-indicative-soft p-4 text-sm text-indicative-strong">
          <p className="flex items-center gap-1.5 font-semibold"><Warning size={16} aria-hidden />Data checks</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-6">
            {[...issues.errors, ...issues.warnings].map((w) => <li key={w}>{w}</li>)}
          </ul>
        </div>
      )}

      <nav aria-label="Capture sections" className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        <ul className="flex gap-1">
          {SECTIONS.map(([id, label]) => (
            <li key={id} className="shrink-0">
              <a href={`#${id}`} className="tap inline-flex h-9 items-center rounded-md border border-line bg-surface px-3 text-sm font-medium text-ink-2 hover:bg-surface-2 hover:text-ink">{label}</a>
            </li>
          ))}
        </ul>
      </nav>

      <SectionCard id="compare" title="Registry comparison" description={`Registry snapshot (AskRera, as of ${dateStr(reg.snapshot_as_of)}) next to the values captured from MahaRERA.`}>
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className={tableCls}>
            <caption className="sr-only">Registry snapshot versus MahaRERA capture</caption>
            <thead>
              <tr>
                <th scope="col" className={thCls}>Field</th>
                <th scope="col" className={thCls}>Registry snapshot</th>
                <th scope="col" className={thCls}>MahaRERA capture</th>
                <th scope="col" className={thCls}>Check</th>
              </tr>
            </thead>
            <tbody className={tbodyCls}>
              <tr><th scope="row" className={`${tdCls} text-left font-normal text-ink-2`}>Promoter</th><td className={tdCls}>{reg.promoter_name_raw ?? "Unavailable"}</td><td className={`${tdCls} text-ink-3`} colSpan={2}>Promoter details are handled by the promoter agents.</td></tr>
              <tr><th scope="row" className={`${tdCls} text-left font-normal text-ink-2`}>Project type</th><td className={tdCls}>{reg.project_type_raw ?? "Unavailable"}</td><td className={`${tdCls} text-ink-3`} colSpan={2}>–</td></tr>
              <tr><th scope="row" className={`${tdCls} text-left font-normal text-ink-2`}>Registration date</th><td className={`${tdCls} tabular-nums`}>{dateStr(reg.registration_date) ?? "Unavailable"}</td><td className={`${tdCls} text-ink-3`} colSpan={2}>–</td></tr>
              {compareRows.map(([label, a, b]) => (
                <tr key={label}>
                  <th scope="row" className={`${tdCls} text-left font-normal text-ink-2`}>{label}</th>
                  <td className={`${tdCls} tabular-nums`}>{a ?? "Unavailable"}</td>
                  <td className={`${tdCls} tabular-nums`}>{b ?? "Not captured"}</td>
                  <td className={tdCls}><Cmp a={a} b={b} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {p.details && (
          <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            <div className="flex justify-between gap-3"><dt className="text-ink-2">Land area</dt><dd className="tabular-nums">{area(d.land_area_sqm)}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-ink-2">Sanctioned built-up</dt><dd className="tabular-nums">{area(d.sanctioned_builtup_sqm)}</dd></div>
          </dl>
        )}
      </SectionCard>

      <SectionCard id="details" title="Project details" description="Land, built-up area, CTS, boundaries, coordinates, planning authority, litigation, encumbrance, bank, extensions.">
        <LastCaptured p={p} entity="rera_project_details" />
        {p.candidates.length > 0 && (
          <ul className="space-y-1 text-sm">
            {p.candidates.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-2 text-ink-2">
                <MapPin size={16} aria-hidden className="text-ink-3" />
                Location candidate <span className="font-mono tabular-nums text-ink">{Number(c.lat)}, {Number(c.lng)}</span>
                <Badge tone={c.status === "approved" ? "verified" : c.status === "pending" ? "indicative" : "neutral"}>{c.status}</Badge>
                {c.status === "pending" && <Link href="/admin/locations" className="text-accent underline">Review in Location review</Link>}
              </li>
            ))}
          </ul>
        )}
        <DetailsForm reraId={reg.rera_id} values={p.details} />
      </SectionCard>

      {(Object.keys(ROW_SECTIONS_CONFIG) as RowSectionKey[]).map((key) => {
        const cfg = ROW_SECTIONS_CONFIG[key];
        const rows = { buildings: p.buildings, unitTypes: p.unitTypes, parking: p.parking, professionals: p.professionals, agents: p.agents }[key];
        return (
          <SectionCard key={key} id={key} title={cfg.title} description={cfg.description}>
            <LastCaptured p={p} entity={ENTITY_FOR[key]} />
            <RowsEditor reraId={reg.rera_id} section={key} initialRows={rows as Record<string, unknown>[]} />
          </SectionCard>
        );
      })}

      <SectionCard id="documents" title="Documents" description="Index the document list, and upload PDFs you downloaded from MahaRERA (QPR, Form 1–3, CC/OC, title, encumbrance, plans). Text is extracted; QPR values are parsed only when clearly labelled.">
        {p.documents.length > 0 && (
          <div className={tableWrapCls}>
            <table className={tableCls}>
              <caption className="sr-only">Documents</caption>
              <thead>
                <tr>
                  <th scope="col" className={thCls}>Document</th>
                  <th scope="col" className={thCls}>Uploaded on</th>
                  <th scope="col" className={thCls}>File</th>
                  <th scope="col" className={thCls}>Text</th>
                  <th scope="col" className={thCls}><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className={tbodyCls}>
                {p.documents.map((doc) => (
                  <tr key={doc.id}>
                    <td className={tdCls}>
                      <span className="flex items-center gap-1.5 font-medium text-ink"><FilePdf size={16} aria-hidden className="text-ink-3" />{doc.doc_name}</span>
                      <span className="text-xs text-ink-3">{DOC_CATEGORY_LABEL[doc.doc_category as keyof typeof DOC_CATEGORY_LABEL] ?? doc.doc_category}</span>
                    </td>
                    <td className={`${tdCls} tabular-nums`}>{doc.uploaded_on ?? "Unavailable"}</td>
                    <td className={tdCls}>
                      {doc.stored_path ? (
                        <span className="text-sm">{doc.bytes ? `${(doc.bytes / 1024 / 1024).toFixed(1)} MB` : ""}{doc.page_count ? ` · ${doc.page_count} p` : ""}</span>
                      ) : <Badge>Index only</Badge>}
                    </td>
                    <td className={tdCls}>
                      {doc.ocr_status === "needed" ? <Badge tone="indicative">No text layer · OCR needed</Badge>
                        : doc.text_method === "pdf_text" ? <Badge tone="verified">{(doc.text_len ?? 0).toLocaleString("en-IN")} chars</Badge>
                        : doc.fetch_status === "failed" ? <Badge tone="danger">Unreadable</Badge> : <span className="text-ink-3">–</span>}
                    </td>
                    <td className={tdCls}><RemoveDocument reraId={reg.rera_id} docId={doc.id} name={doc.doc_name} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {p.qpr.length > 0 && (
          <div className="overflow-x-auto rounded-lg border border-line">
            <table className={tableCls}>
              <caption className="border-b border-line px-3 py-2 text-left text-sm font-semibold text-ink">Quarterly progress (parsed)</caption>
              <thead>
                <tr>
                  <th scope="col" className={thCls}>Quarter</th>
                  <th scope="col" className={thCls}>% complete</th>
                  <th scope="col" className={thCls}>Units booked</th>
                  <th scope="col" className={thCls}>Funds utilised</th>
                </tr>
              </thead>
              <tbody className={tbodyCls}>
                {p.qpr.map((q) => (
                  <tr key={q.id}>
                    <td className={`${tdCls} tabular-nums`}>{q.quarter}</td>
                    <td className={`${tdCls} tabular-nums`}>{q.construction_pct == null ? "Not found" : `${q.construction_pct}%`}</td>
                    <td className={`${tdCls} tabular-nums`}>{q.units_booked ?? "Not found"}</td>
                    <td className={`${tdCls} tabular-nums`}>{q.funds_utilised == null ? "Not found" : formatInr(q.funds_utilised)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <DocumentForm reraId={reg.rera_id} categories={DOC_CATEGORIES.map((c) => [c, DOC_CATEGORY_LABEL[c]])} />
      </SectionCard>

      <SectionCard id="conflicts" title="Conflicts & history" description="Disagreements with other sources (MahaRERA wins) and every previous value.">
        {p.conflicts.length === 0 ? <p className="text-sm text-ink-3">No conflicts logged.</p> : (
          <div className="overflow-x-auto rounded-lg border border-line">
            <table className={tableCls}>
              <caption className="border-b border-line px-3 py-2 text-left text-sm font-semibold text-ink">Conflicts</caption>
              <thead>
                <tr>
                  <th scope="col" className={thCls}>Field</th>
                  <th scope="col" className={thCls}>MahaRERA value</th>
                  <th scope="col" className={thCls}>Other value</th>
                  <th scope="col" className={thCls}>Resolution</th>
                </tr>
              </thead>
              <tbody className={tbodyCls}>
                {p.conflicts.map((c) => (
                  <tr key={c.id}>
                    <td className={tdCls}>{c.field.replace(/_/g, " ")}<span className="block text-xs text-ink-3">{c.entity}</span></td>
                    <td className={tdCls}>{c.value_a ?? "–"}<span className="block text-xs text-ink-3">{c.source_a}</span></td>
                    <td className={tdCls}>{c.value_b ?? "–"}<span className="block text-xs text-ink-3">{c.source_b}</span></td>
                    <td className={tdCls}><Badge tone={c.resolution === "maharera_wins" ? "verified" : "indicative"}>{(c.resolution ?? "open").replace(/_/g, " ")}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {p.history.length === 0 ? <p className="text-sm text-ink-3">No changes recorded yet.</p> : (
          <div className={tableWrapCls}>
            <table className={tableCls}>
              <caption className="border-b border-line px-3 py-2 text-left text-sm font-semibold text-ink">History (latest 50)</caption>
              <thead>
                <tr>
                  <th scope="col" className={thCls}>When (IST)</th>
                  <th scope="col" className={thCls}>Field</th>
                  <th scope="col" className={thCls}>Old</th>
                  <th scope="col" className={thCls}>New</th>
                  <th scope="col" className={thCls}>By / source</th>
                </tr>
              </thead>
              <tbody className={tbodyCls}>
                {p.history.map((h) => (
                  <tr key={h.id}>
                    <td className={`${tdCls} whitespace-nowrap tabular-nums`}>{ist(h.changed_at)}</td>
                    <td className={tdCls}>{h.field === "_row" ? "row removed" : h.field.replace(/_/g, " ")}<span className="block text-xs text-ink-3">{h.entity}</span></td>
                    <td className={`${tdCls} wrap-anywhere max-w-64`}>{h.old_value ?? "–"}</td>
                    <td className={`${tdCls} wrap-anywhere max-w-64`}>{h.new_value ?? "–"}</td>
                    <td className={`${tdCls} text-xs text-ink-2`}>{h.email ?? "system"}<span className="block text-ink-3">{h.source}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>
      <SectionCard id="manual-checks" title="Manual checks" description="Due-diligence checks that cannot be automated: court-record search, MCA charges, research findings and review of pending records. Each save is audited and recomputes this registration's risk.">
        {checks ? <ManualChecksPanel data={checks} /> : <p className="text-sm text-ink-2">Could not load the manual checks for this registration.</p>}
      </SectionCard>
    </div>
  );
}
