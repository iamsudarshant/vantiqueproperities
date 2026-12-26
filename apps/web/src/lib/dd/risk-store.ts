import "server-only";
import type { RowDataPacket } from "@/lib/pg-compat";
import { pool, query } from "../db";
import { consolidate, type Consolidated } from "./consolidate";
import { MAHARERA_ASSESSMENT_LABEL } from "./source-label";
import { assess, emptyInputs, inputsHash, insolvencyOf, isOpenStatus, RISK_ENGINE_VERSION, type Citation, type Finding, type RiskInputs, type RiskReport } from "./risk";

/**
 * Risk loader (DB → RiskInputs) and store (risk_assessments, new version only when the inputs hash changes).
 * Sources: rera_registrations / rera_* (L3), the consolidated L1 capture (complaint direction, hidden rows, encumbrance
 * detail state, citations), litigation (accepted legal_records matches; project_file rows), legal_checks, promoter_charges,
 * research_findings, projects / location_candidates, conflict_log.
 */

const n = (v: unknown) => (v == null ? null : Number(v));
const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10); // IST date

export async function loadRiskInputs(reraId: string, opts: { asOf?: string; consolidated?: Consolidated | null } = {}): Promise<RiskInputs> {
  const i = emptyInputs(reraId, opts.asOf ?? today());
  const [reg] = await query<RowDataPacket>(
    "SELECT rera_id, project_id, developer_id, status, original_completion, proposed_completion, total_units FROM rera_registrations WHERE rera_id = ?", [reraId],
  );
  if (!reg) throw new Error(`Unknown registration ${reraId}.`);
  const cons = opts.consolidated !== undefined ? opts.consolidated : (await consolidate({ reraId })).projects.find((p) => p.registrationNo === reraId) ?? null;
  const cap = cons?.capture ?? null;
  const devId = reg.developer_id == null ? null : Number(reg.developer_id);
  const [details] = await query<RowDataPacket>("SELECT * FROM rera_project_details WHERE rera_id = ?", [reraId]);

  // Citations: every section of the capture → file + tile.
  if (cons) {
    for (const [sec, s] of Object.entries(cons.sectionSource)) i.citations[sec] = [{ kind: "file", fileId: s.fileId, file: MAHARERA_ASSESSMENT_LABEL, tile: null }];
  }

  /* registration */
  const extFromDates = (() => {
    const o = details?.original_completion ?? cap?.basic.originalCompletion, r = details?.revised_completion ?? cap?.basic.revisedCompletion;
    if (!o) return null;
    if (!r) return cap?.basic.revisedCompletionApplicable === false || cap ? 0 : null;
    return String(r).slice(0, 10) > String(o).slice(0, 10) ? 1 : 0;
  })();
  i.registration = {
    status: reg.status ?? null, pageStatus: details?.project_status_text ?? cap?.basic.status ?? null,
    extensionCount: details?.extension_count != null ? Number(details.extension_count) : extFromDates, extensionInferred: details?.extension_count == null && extFromDates === 1,
  };

  /* land */
  const lt: string | null = details?.landowner_types ?? (cap?.landowners.typesChecked.length ? cap.landowners.typesChecked.join(", ") : null);
  const docs = await query<RowDataPacket>("SELECT doc_category, doc_name, source_file_id FROM rera_documents WHERE rera_id = ?", [reraId]);
  const docsKnown = docs.length > 0 || !!cap;
  const hasDoc = (cat: string) => docs.some((d) => d.doc_category === cat) || (!!cap && cap.documents.some((d) => docCat(d.type) === cat));
  const [{ c: conflicts }] = await query<RowDataPacket>(
    "SELECT COUNT(*) c FROM conflict_log WHERE (entity_id = ? OR entity_id LIKE ?) AND resolution IS NULL", [reraId, `${reraId}:%`],
  );
  const [{ c: landConflicts }] = await query<RowDataPacket>(
    `SELECT COUNT(*) c FROM conflict_log WHERE (entity_id = ? OR entity_id LIKE ?) AND resolution IS NULL
        AND (field REGEXP 'land|cts|landowner|promoter|ownership|area_sqm|Sqm')`, [reraId, `${reraId}:%`],
  );
  i.land = {
    landownerTypes: lt ? lt.split(/,\s*/) : null,
    thirdPartyLandowner: lt == null && !cap ? null : /landowner/i.test(lt ?? "") || (cap?.landowners.rows.length ?? 0) > 0,
    titleReportPresent: docsKnown ? hasDoc("title_report") : null,
    ctsPresent: details?.cts_survey_no ? true : cap ? !!cap.land.ctsSurveyNo : null,
    conveyanceDone: details || cap ? !!(details?.conveyance_legal_entity || details?.conveyance_legal_society || cap?.conveyance.legalEntity || cap?.conveyance.legalSociety) : null,
    ownershipConflicts: cons || details ? Number(landConflicts) : null,
    promoterChange: cap ? cap.complaints.rows.some((r) => r.respondentIsOtherCompany) : null,
  };

  /* legal */
  const lit = await query<RowDataPacket>(
    `SELECT forum, case_no, case_type, status, source_url, entry_kind, review_status, rera_id, developer_id, summary FROM litigation
      WHERE (rera_id = ? ${devId ? "OR (rera_id IS NULL AND developer_id = ?)" : ""}) AND review_status <> 'rejected'`, devId ? [reraId, devId] : [reraId],
  );
  const accepted = lit.filter((l) => l.review_status === "accepted" && l.entry_kind !== "project_file");
  const screened = devId ? (await query<RowDataPacket>("SELECT COUNT(*) c FROM legal_checks WHERE developer_id = ?", [devId]))[0].c > 0 : false;
  const complaints = cap?.complaints.rows ?? null;
  const pfComplaints = lit.filter((l) => l.entry_kind === "project_file" && l.forum === "maharera_complaint");
  const against = complaints ? complaints.filter((c) => c.direction === "against_promoter") : pfComplaints.length ? pfComplaints.filter((l) => /against the promoter/i.test(l.summary ?? "")) : null;
  const cases = cap?.litigation.cases ?? null;
  i.legal = {
    litigationDeclared: details?.litigation_declared != null ? !!Number(details.litigation_declared) : cap?.litigation.declared ?? null,
    litigationCases: cases ? cases.length : null, openLitigationCases: cases ? cases.filter((c) => isOpenStatus(c.status) || /ongoing|pending/i.test(c.status ?? "")).length : null,
    complaintsAgainst: against ? against.length : null,
    complaintsAgainstOpen: against ? against.filter((c) => isOpenStatus((c as { status: string | null }).status)).length : null,
    complaintsByPromoter: complaints ? complaints.filter((c) => c.direction === "by_promoter").length : null,
    complaintsAmbiguous: complaints ? complaints.filter((c) => c.direction === "ambiguous").length : null,
    appealsAgainst: cap ? cap.appeals.rows.filter((a) => a.direction !== "by_promoter").length : null,
    regulatoryActions: cap ? cap.complaints.rows.filter((c) => c.direction === "regulator").length + cap.nonCompliance.length : null,
    legalRecords: screened || accepted.length
      ? accepted.map((l) => ({ forum: l.forum, caseType: l.case_type, caseNo: l.case_no, status: l.status, sourceUrl: l.source_url, insolvency: insolvencyOf({ forum: l.forum, caseType: l.case_type, status: l.status }) }))
      : null,
    unresolvedConflicts: Number(conflicts),
    unreviewedLegal: lit.filter((l) => l.entry_kind === "project_file" && l.review_status === "pending"
      && (l.forum !== "maharera_complaint" || /against the promoter/i.test(l.summary ?? ""))
      && !(l.forum === "maharera_appeal" && /by the promoter|filed by promoter/i.test(l.summary ?? ""))).length,
  };
  i.citations.legal_records = accepted.filter((l) => l.source_url).map((l): Citation => ({ kind: "url", url: l.source_url, sourceName: l.forum, fetchedAt: null }));
  i.citations.conflicts = [{ kind: "db", table: "conflict_log", ref: reraId }];

  /* promoter */
  const charges = devId ? await query<RowDataPacket>("SELECT status FROM promoter_charges WHERE developer_id = ?", [devId]) : [];
  const others = devId ? await query<RowDataPacket>("SELECT status FROM rera_registrations WHERE developer_id = ? AND rera_id <> ?", [devId, reraId]) : null;
  i.promoter = {
    insolvencyScreened: screened,
    openCharges: charges.length ? charges.filter((c) => c.status === "open").length : null,
    otherProjectsTotal: others ? others.length : null,
    otherProjectsLapsed: others ? others.filter((o) => o.status === "lapsed" || o.status === "deregistered").length : null,
  };
  i.citations.registry = [{ kind: "db", table: "rera_registrations", ref: devId ? `developer ${devId}` : reraId }];

  /* approvals */
  const ccDocs = docs.filter((d) => d.doc_category === "cc");
  i.approvals = {
    ccRows: docsKnown ? (ccDocs.length || cap?.ccNa.rows || 0) : null,
    ccWithDetails: docsKnown ? Math.max(ccDocs.filter((d) => !/details blank/i.test(d.doc_name)).length, cap?.ccNa.withDetails ?? 0) : null,
    layoutApproval: docsKnown ? hasDoc("layout_plan") : null,
    buildingPlanApproval: docsKnown ? hasDoc("sanctioned_plan") : null,
  };

  /* construction */
  const st = String(details?.project_status_text ?? cap?.basic.status ?? reg.status ?? "").toLowerCase();
  const orig = details?.original_completion ?? cap?.basic.originalCompletion ?? reg.original_completion ?? null;
  const rev = details?.revised_completion ?? cap?.basic.revisedCompletion ?? (cap ? null : reg.proposed_completion) ?? null;
  i.construction = {
    originalCompletion: orig ? String(orig).slice(0, 10) : null, revisedCompletion: rev ? String(rev).slice(0, 10) : null,
    revisedApplicable: cap ? cap.basic.revisedCompletionApplicable : rev ? true : null,
    completed: !st || st === "unknown" ? null : /complet/.test(st),
  };

  /* encumbrance */
  const enc = await query<RowDataPacket>("SELECT available_in_cersai FROM rera_encumbrances WHERE rera_id = ?", [reraId]);
  const encDeclared = details?.has_financial_encumbrance != null ? !!Number(details.has_financial_encumbrance) : cap?.encumbrance.declared ?? null;
  // The capture's detail table only describes the declaration it was printed with: when L3 holds a different
  // declaration (another source won), the detail state is unknown rather than "empty".
  const capDetail = cap && cap.encumbrance.declared === encDeclared && cap.encumbrance.state !== "absent" && cap.encumbrance.state !== "collapsed" ? cap.encumbrance.state : null;
  i.encumbrance = {
    declared: encDeclared,
    detailState: enc.length ? "present" : capDetail,
    rows: enc.length || (cap ? cap.encumbrance.rows.length : null),
    notInCersai: enc.length ? enc.filter((e) => e.available_in_cersai != null && Number(e.available_in_cersai) === 0).length : cap ? cap.encumbrance.rows.filter((r) => r.availableInCersai === false).length : null,
    promoterChargesOpen: i.promoter.openCharges,
  };

  /* buildings / units / parking */
  const [b] = await query<RowDataPacket>("SELECT COUNT(*) c, SUM(total_units) t FROM rera_buildings WHERE rera_id = ?", [reraId]);
  const [u] = await query<RowDataPacket>("SELECT COUNT(*) c, SUM(total_units) t FROM rera_unit_types WHERE rera_id = ?", [reraId]);
  const [pk] = await query<RowDataPacket>("SELECT COUNT(*) c, SUM(total) t FROM rera_parking WHERE rera_id = ?", [reraId]);
  const unitsTotal = n(u.t) ?? n(b.t) ?? cap?.units.totals.total ?? (cap?.units.rows.length ? cap.units.rows.reduce((a, r) => a + (r.count ?? r.total ?? 0), 0) : null) ?? n(reg.total_units);
  const multi = cons && cons.captures.length > 1 ? cons.captures.map((c) => {
    const t = c.payload.units as { total?: unknown } | undefined;
    return JSON.stringify(t?.total ?? null);
  }) : null;
  i.buildings = {
    buildingRows: Number(b.c) || (cap ? cap.buildings.rows.length : null), unitRows: Number(u.c) || (cap ? cap.units.rows.length : null), unitsTotal,
    parkingRows: Number(pk.c) || (cap ? cap.parking.rows.length : null), parkingTotal: n(pk.t) ?? (cap ? cap.parking.rows.reduce((a, r) => a + (r.total ?? 0), 0) : null),
    hiddenRows: cap ? cap.buildings.hiddenRows + cap.units.hiddenRows + cap.parking.hiddenRows : 0,
    unitTotalsConsistent: multi ? multi.filter((x) => x !== "null").every((x, _, a) => x === a[0]) : null,
  };
  if (cap && cap.buildings.state === "hidden") i.buildings.buildingRows = Number(b.c) || null;

  /* location */
  const [proj] = reg.project_id ? await query<RowDataPacket>("SELECT location_status FROM projects WHERE id = ?", [reg.project_id]) : [];
  const [cand] = reg.project_id ? await query<RowDataPacket>("SELECT COUNT(*) c FROM location_candidates WHERE project_id = ? AND method = 'maharera_screenshot' AND status = 'pending'", [reg.project_id]) : [{ c: 0 }];
  const [shared] = await query<RowDataPacket>("SELECT COUNT(*) c FROM conflict_log WHERE entity = 'dd_quality' AND entity_id = ? AND field = 'shared_coordinates' AND resolution IS NULL", [reraId]);
  const ls = proj?.location_status;
  i.location = {
    status: ls === "verified" ? "verified" : ls === "geocoded" ? "geocoded" : Number(cand?.c) > 0 ? "candidate" : cap ? (cap.address.coords.ok ? null : cap.address.coords.reason === "missing" || cap.address.coords.reason === "zero" ? "missing" : "invalid") : null,
    sharedCoordinate: Number(shared.c) > 0 || !!cons?.sharedCoordinate, crz: null, flood: null,
  };

  /* research findings */
  const f = await query<RowDataPacket>(
    `SELECT id, title, nature, severity, adverse, review_status, finding_type, source_url, source_name FROM research_findings
      WHERE (rera_id = ? ${devId ? "OR developer_id = ?" : ""}) AND review_status <> 'rejected' ORDER BY id`, devId ? [reraId, devId] : [reraId],
  );
  i.findings = f.map((r): Finding => ({
    id: Number(r.id), title: r.title, nature: r.nature, severity: r.severity, adverse: !!Number(r.adverse), reviewStatus: r.review_status, findingType: r.finding_type,
    sourceUrl: r.source_url, sourceName: r.source_name,
  }));
  return i;
}

function docCat(type: string | null): string {
  const t = (type ?? "").toLowerCase();
  if (/legal title|title report|title certificate/.test(t)) return "title_report";
  if (/layout/.test(t)) return "layout_plan";
  if (/building plan|sanction/.test(t)) return "sanctioned_plan";
  if (/commencement/.test(t)) return "cc";
  return "other";
}

export type StoredAssessment = { id: number; reraId: string; version: number; computedAt: string; report: RiskReport; inputsHash: string };

/** Compute and store a new version only when the inputs changed. */
export async function computeAndStoreRisk(reraId: string, opts: { asOf?: string; consolidated?: Consolidated | null; dryRun?: boolean } = {}): Promise<{ stored: boolean; version: number; report: RiskReport; hash: string }> {
  const inputs = await loadRiskInputs(reraId, opts);
  const report = assess(inputs);
  const hash = inputsHash(inputs);
  const [[last]] = await pool().query<RowDataPacket[]>("SELECT version, inputs_hash, engine_version FROM risk_assessments WHERE rera_id = ? ORDER BY version DESC LIMIT 1", [reraId]);
  // Store a new version when the inputs OR the rules (engine version) changed.
  if (last && last.inputs_hash === hash && last.engine_version === RISK_ENGINE_VERSION) return { stored: false, version: Number(last.version), report, hash };
  const version = (last ? Number(last.version) : 0) + 1;
  if (opts.dryRun) return { stored: false, version, report, hash };
  await pool().query(
    `INSERT INTO risk_assessments (rera_id, version, engine_version, total_score, band, coverage, verdict, categories, report, inputs_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [reraId, version, RISK_ENGINE_VERSION, report.totalScore, report.band, report.coverage, report.verdict,
      JSON.stringify(report.categories.map((c) => ({ key: c.key, label: c.label, weight: c.weight, score: c.score, band: c.band, coverage: c.coverage }))), JSON.stringify(report), hash],
  );
  await pool().query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (NULL, 'dd.risk', 'rera_registration', ?, ?)", [
    reraId, JSON.stringify({ version, score: report.totalScore, band: report.band, coverage: report.coverage, verdict: report.verdict }),
  ]);
  return { stored: true, version, report, hash };
}

export async function latestRisk(reraId: string): Promise<StoredAssessment | null> {
  const [r] = await query<RowDataPacket>("SELECT id, rera_id, version, computed_at, report, inputs_hash FROM risk_assessments WHERE rera_id = ? ORDER BY version DESC LIMIT 1", [reraId]);
  if (!r) return null;
  return { id: Number(r.id), reraId: r.rera_id, version: Number(r.version), computedAt: r.computed_at, report: JSON.parse(r.report) as RiskReport, inputsHash: r.inputs_hash };
}
