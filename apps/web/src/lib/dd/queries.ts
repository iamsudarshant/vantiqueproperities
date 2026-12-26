import "server-only";
import type { RowDataPacket } from "@/lib/pg-compat";
import { query } from "../db";
import { sqmToSqft } from "./normalize";
import { latestRisk } from "./risk-store";
import { publicRiskView, type RiskReport } from "./risk";

/**
 * Read models for Admin → Source files and the 20-module project dossier (no UI here).
 * Sensitive L1 values (bank account numbers) never leave this module: they are replaced by SENSITIVE_PLACEHOLDER.
 * Every dossier module returns { status: "ok", data } or { status: "missing", reason } - never silently empty.
 */

export const SENSITIVE_PLACEHOLDER = "[withheld: bank account details are kept in the source file only]";
export const NOT_AVAILABLE = "Not available in source files";

const num = (v: unknown) => (v == null ? null : Number(v));

/* ------------------------------------------------------------------ Admin → Source files */

export type SourceFilesSummary = {
  total: number; images: number; documents: number; processed: number; failed: number; manualVerification: number; duplicates: number;
  conflicts: number; needsRecapture: number; missing: number; unprocessed: number;
};

export async function getSourceFilesSummary(): Promise<SourceFilesSummary> {
  const [[f], [c]] = await Promise.all([
    query<RowDataPacket>(
      `SELECT COUNT(*) total, SUM(kind = 'image') images, SUM(kind IN ('pdf','document','spreadsheet','text')) documents,
              SUM(status = 'processed') processed, SUM(status = 'failed') failed, SUM(status = 'manual_review') manual, SUM(status = 'duplicate') duplicates,
              SUM(needs_recapture = 1) recapture, SUM(status = 'missing') missing, SUM(status = 'new') unprocessed
         FROM source_files`,
    ),
    query<RowDataPacket>("SELECT COUNT(*) n FROM conflict_log WHERE entity IN ('dd_capture','dd_quality','rera_project_details','rera_buildings','rera_unit_types','rera_parking','rera_encumbrances') AND resolution IS NULL"),
  ]);
  return {
    total: Number(f.total ?? 0), images: Number(f.images ?? 0), documents: Number(f.documents ?? 0), processed: Number(f.processed ?? 0), failed: Number(f.failed ?? 0),
    manualVerification: Number(f.manual ?? 0), duplicates: Number(f.duplicates ?? 0), conflicts: Number(c.n ?? 0), needsRecapture: Number(f.recapture ?? 0),
    missing: Number(f.missing ?? 0), unprocessed: Number(f.unprocessed ?? 0),
  };
}

export type SourceFileFilters = {
  q?: string | null; status?: string | null; kind?: string | null; classification?: string | null; reraId?: string | null;
  needsRecapture?: boolean | null; verification?: "verified" | "unverified" | "manual_review" | "conflict" | null;
  sort?: "name" | "status" | "processed" | "rera" | "id" | null; dir?: "asc" | "desc"; page?: number; perPage?: number;
};

export type SourceFileRow = {
  id: number; name: string; relPath: string; ext: string; kind: string; bytes: number; status: string; classification: string | null; viewId: string | null;
  relatedReraId: string | null; projectId: number | null; projectName: string | null; projectSlug: string | null;
  verification: { verified: number; unverified: number; manualReview: number; conflict: number; rejected: number };
  needsRecapture: boolean; recaptureReason: string | null; duplicateOf: number | null; processedAt: string | null; error: string | null;
};

const SORTS: Record<string, string> = { name: "f.rel_path", status: "f.status", processed: "f.processed_at", rera: "f.related_rera_id", id: "f.id" };
export const SOURCE_FILE_STATUSES = ["new", "processed", "failed", "manual_review", "duplicate", "skipped", "missing"] as const;

export async function listSourceFiles(filters: SourceFileFilters = {}): Promise<{ rows: SourceFileRow[]; total: number; page: number; perPage: number }> {
  const where: string[] = ["1=1"];
  const params: unknown[] = [];
  if (filters.q?.trim()) {
    const like = `%${filters.q.trim().replace(/[%_\\]/g, "\\$&")}%`;
    where.push("(f.rel_path LIKE ? OR f.related_rera_id LIKE ? OR p.name LIKE ?)");
    params.push(like, like, like);
  }
  if (filters.status && (SOURCE_FILE_STATUSES as readonly string[]).includes(filters.status)) {
    where.push("f.status = ?");
    params.push(filters.status);
  }
  if (filters.kind) {
    where.push("f.kind = ?");
    params.push(filters.kind);
  }
  if (filters.classification) {
    where.push("f.classification = ?");
    params.push(filters.classification);
  }
  if (filters.reraId) {
    where.push("f.related_rera_id = ?");
    params.push(filters.reraId.trim().toUpperCase());
  }
  if (filters.needsRecapture != null) where.push(filters.needsRecapture ? "f.needs_recapture = 1" : "f.needs_recapture = 0");
  if (filters.verification) {
    where.push("EXISTS (SELECT 1 FROM extracted_fields x WHERE x.file_id = f.id AND x.verification_status = ?)");
    params.push(filters.verification);
  }
  const perPage = Math.min(200, Math.max(1, filters.perPage ?? 50));
  const page = Math.max(1, filters.page ?? 1);
  const col = SORTS[filters.sort ?? "name"] ?? "f.rel_path";
  const from = "source_files f LEFT JOIN rera_registrations r ON r.rera_id = f.related_rera_id LEFT JOIN projects p ON p.id = r.project_id";
  const [[{ n }], rows] = await Promise.all([
    query<{ n: number }>(`SELECT COUNT(*) n FROM ${from} WHERE ${where.join(" AND ")}`, params),
    query<RowDataPacket>(
      `SELECT f.*, p.id project_id, p.name project_name, p.slug project_slug,
              (SELECT COUNT(*) FROM extracted_fields x WHERE x.file_id = f.id AND x.verification_status = 'verified') v_ok,
              (SELECT COUNT(*) FROM extracted_fields x WHERE x.file_id = f.id AND x.verification_status = 'unverified') v_un,
              (SELECT COUNT(*) FROM extracted_fields x WHERE x.file_id = f.id AND x.verification_status = 'manual_review') v_mr,
              (SELECT COUNT(*) FROM extracted_fields x WHERE x.file_id = f.id AND x.verification_status = 'conflict') v_cf,
              (SELECT COUNT(*) FROM extracted_fields x WHERE x.file_id = f.id AND x.verification_status = 'rejected') v_rj
         FROM ${from} WHERE ${where.join(" AND ")}
        ORDER BY ${col} IS NULL, ${col} ${filters.dir === "desc" ? "DESC" : "ASC"}, f.id LIMIT ? OFFSET ?`,
      [...params, perPage, (page - 1) * perPage],
    ),
  ]);
  return {
    total: Number(n), page, perPage,
    rows: rows.map((r) => ({
      id: Number(r.id), name: String(r.rel_path).split("/").pop() ?? r.rel_path, relPath: r.rel_path, ext: r.ext, kind: r.kind, bytes: Number(r.bytes), status: r.status,
      classification: r.classification, viewId: r.view_id, relatedReraId: r.related_rera_id, projectId: num(r.project_id), projectName: r.project_name ?? null,
      projectSlug: r.project_slug ?? null,
      verification: { verified: Number(r.v_ok), unverified: Number(r.v_un), manualReview: Number(r.v_mr), conflict: Number(r.v_cf), rejected: Number(r.v_rj) },
      needsRecapture: !!Number(r.needs_recapture), recaptureReason: r.recapture_reason, duplicateOf: num(r.duplicate_of), processedAt: r.processed_at, error: r.error,
    })),
  };
}

export type FieldView = {
  id: number; extractionId: number; engine: string; fieldPath: string; section: string; original: string | null; normalized: string | null; unit: string | null;
  sqft: number | null; tile: string | null; confidence: number; status: string; verifiedBy: string | null; verifiedAt: string | null; note: string | null; sensitive: boolean;
};

export async function getFileDetail(id: number) {
  const [file] = await query<RowDataPacket>(
    `SELECT f.*, p.id project_id, p.name project_name, p.slug project_slug FROM source_files f
       LEFT JOIN rera_registrations r ON r.rera_id = f.related_rera_id LEFT JOIN projects p ON p.id = r.project_id WHERE f.id = ?`, [id],
  );
  if (!file) return null;
  const [extractions, fields, conflicts] = await Promise.all([
    query<RowDataPacket>(
      `SELECT id, engine, engine_version, status, unreadable_count, registration_no, source_name, error, created_at, CHAR_LENGTH(ocr_text) ocr_len
         FROM file_extractions WHERE file_id = ? ORDER BY id DESC`, [id],
    ),
    query<RowDataPacket>(
      `SELECT ef.*, e.engine, COALESCE(u.email, u.phone) verified_by_label FROM extracted_fields ef JOIN file_extractions e ON e.id = ef.extraction_id
         LEFT JOIN users u ON u.id = ef.verified_by
        WHERE ef.file_id = ? ORDER BY e.id DESC, ef.id`, [id],
    ),
    file.related_rera_id
      ? query<RowDataPacket>(
        `SELECT id, entity, field, value_a, source_a, value_b, source_b, resolution, created_at FROM conflict_log
          WHERE (entity_id = ? OR entity_id LIKE ?) ORDER BY resolution IS NULL DESC, id DESC LIMIT 200`, [file.related_rera_id, `${file.related_rera_id}:%`],
      )
      : Promise.resolve([] as RowDataPacket[]),
  ]);
  const [ocr] = await query<RowDataPacket>("SELECT ocr_text, engine FROM file_extractions WHERE file_id = ? AND ocr_text IS NOT NULL ORDER BY id DESC LIMIT 1", [id]);
  const mapField = (r: RowDataPacket): FieldView => {
    const sensitive = !!Number(r.is_sensitive);
    return {
      id: Number(r.id), extractionId: Number(r.extraction_id), engine: r.engine, fieldPath: r.field_path, section: r.section,
      original: sensitive ? SENSITIVE_PLACEHOLDER : r.original_value, normalized: sensitive ? null : r.normalized_value, unit: r.unit,
      sqft: r.unit === "sqm" && r.normalized_value != null ? sqmToSqft(Number(r.normalized_value)) : null,
      tile: r.tile_or_page, confidence: Number(r.confidence), status: r.verification_status, verifiedBy: r.verified_by_label ?? null, verifiedAt: r.verified_at, note: r.note, sensitive,
    };
  };
  return {
    file: {
      id: Number(file.id), name: String(file.rel_path).split("/").pop(), relPath: file.rel_path, ext: file.ext, kind: file.kind, bytes: Number(file.bytes), sha256: file.sha256,
      mtime: file.mtime, status: file.status, classification: file.classification, viewId: file.view_id, relatedReraId: file.related_rera_id, duplicateOf: num(file.duplicate_of),
      needsRecapture: !!Number(file.needs_recapture), recaptureReason: file.recapture_reason, error: file.error, firstSeen: file.first_seen, lastSeen: file.last_seen,
      processedAt: file.processed_at, projectId: num(file.project_id), projectName: file.project_name ?? null, projectSlug: file.project_slug ?? null,
      /** Admin-guarded route that streams the original file (see src/app/api/admin/dd/files/[id]/route.ts). */
      originalUrl: `/api/admin/dd/files/${Number(file.id)}`,
    },
    extractions: extractions.map((e) => ({
      id: Number(e.id), engine: e.engine, engineVersion: e.engine_version, status: e.status, unreadableCount: Number(e.unreadable_count), registrationNo: e.registration_no,
      sourceName: e.source_name, error: e.error, createdAt: e.created_at, hasOcrText: Number(e.ocr_len ?? 0) > 0,
    })),
    fields: fields.map(mapField),
    ocrText: ocr?.ocr_text ?? null,
    ocrEngine: ocr?.engine ?? null,
    conflicts: conflicts.map((c) => ({ id: Number(c.id), entity: c.entity, field: c.field, valueA: c.value_a, sourceA: c.source_a, valueB: c.value_b, sourceB: c.source_b, resolution: c.resolution, createdAt: c.created_at })),
  };
}
export type FileDetail = NonNullable<Awaited<ReturnType<typeof getFileDetail>>>;

/* ------------------------------------------------------------------ project dossier */

export type Module<T> = { status: "ok"; data: T; source: "verified" | "unverified" | "mixed" | "external" } | { status: "missing"; reason: string };

const ok = <T,>(data: T, source: "verified" | "unverified" | "mixed" | "external" = "unverified"): Module<T> => ({ status: "ok", data, source });
const missing = (reason = NOT_AVAILABLE): Module<never> => ({ status: "missing", reason });
const has = (o: Record<string, unknown> | null | undefined, keys: string[]) => !!o && keys.some((k) => o[k] != null && o[k] !== "");

export const DOSSIER_MODULES = [
  "overview", "sourceFiles", "land", "address", "promoter", "building", "units", "parking", "approvals", "technicalDocuments", "complaints", "appeals",
  "legalRecords", "insolvency", "encumbrances", "locationIntelligence", "riskAssessment", "buyerDueDiligence", "finalRecommendation", "sourcesAudit",
] as const;

/**
 * Everything the 20 project modules need. `team` = signed-in admin/editor/agent: includes the verdict module; for
 * the public, module 19 is { status: "missing", reason: "team only" } and the risk module is the public view.
 */
export async function getProjectDossier(reraIdRaw: string, opts: { team: boolean; verdict?: boolean } = { team: false }) {
  const reraId = reraIdRaw.trim().toUpperCase();
  const [reg] = await query<RowDataPacket>(
    `SELECT r.*, p.id pid, p.name project_name, p.slug project_slug, p.location_status, p.lat, p.lng, d.legal_name developer_name, d.cin_or_llpin
       FROM rera_registrations r LEFT JOIN projects p ON p.id = r.project_id LEFT JOIN developers d ON d.id = r.developer_id WHERE r.rera_id = ?`, [reraId],
  );
  if (!reg) return null;
  const devId = num(reg.developer_id);
  const like = `${reraId}:%`;
  const [details, buildings, units, parking, persons, documents, enc, litigation, files, prov, conflicts, history, candidates, findings, charges, legalAccepted] = await Promise.all([
    query<RowDataPacket>("SELECT * FROM rera_project_details WHERE rera_id = ?", [reraId]),
    query<RowDataPacket>("SELECT * FROM rera_buildings WHERE rera_id = ? ORDER BY building_name, wing", [reraId]),
    query<RowDataPacket>("SELECT * FROM rera_unit_types WHERE rera_id = ? ORDER BY building_name, carpet_area_sqm", [reraId]),
    query<RowDataPacket>("SELECT * FROM rera_parking WHERE rera_id = ? ORDER BY building_name, parking_type", [reraId]),
    query<RowDataPacket>("SELECT name, designation, din FROM rera_promoter_persons WHERE rera_id = ? ORDER BY id", [reraId]),
    query<RowDataPacket>("SELECT id, doc_category, doc_name, doc_type_raw, source_section, uploaded_on, source_url, source_file_id FROM rera_documents WHERE rera_id = ? ORDER BY source_section, uploaded_on, id", [reraId]),
    query<RowDataPacket>("SELECT asset_details, lender, charge_holder, secured_amount, available_in_cersai, source_file_id FROM rera_encumbrances WHERE rera_id = ?", [reraId]),
    query<RowDataPacket>(
      `SELECT id, forum, case_no, case_type, filing_date, order_date, parties, status, summary, source_url, entry_kind, review_status, source_file_id, rera_id
         FROM litigation WHERE (rera_id = ? ${devId ? "OR (rera_id IS NULL AND developer_id = ?)" : ""}) AND review_status <> 'rejected' ORDER BY filing_date DESC, id DESC`,
      devId ? [reraId, devId] : [reraId],
    ),
    query<RowDataPacket>(
      `SELECT f.id, f.rel_path, f.kind, f.status, f.needs_recapture, f.recapture_reason, f.processed_at,
              (SELECT COUNT(*) FROM extracted_fields x WHERE x.file_id = f.id AND x.verification_status = 'verified') verified,
              (SELECT COUNT(*) FROM extracted_fields x WHERE x.file_id = f.id AND x.verification_status IN ('manual_review','conflict')) review
         FROM source_files f WHERE f.related_rera_id = ? ORDER BY f.id`, [reraId],
    ),
    query<RowDataPacket>(
      `SELECT entity_type, entity_id, field_name, source_type, source_file_id, source_tile, source_name, source_ref, confidence, confidence_score, retrieved_at
         FROM field_provenance WHERE is_current = 1 AND (entity_id = ? OR entity_id LIKE ?) ORDER BY id DESC LIMIT 500`, [reraId, like],
    ),
    query<RowDataPacket>("SELECT id, entity, field, value_a, source_a, value_b, source_b, resolution, created_at FROM conflict_log WHERE entity_id = ? OR entity_id LIKE ? ORDER BY id DESC LIMIT 200", [reraId, like]),
    query<RowDataPacket>("SELECT entity, entity_id, field, old_value, new_value, source, changed_at FROM record_history WHERE entity_id = ? OR entity_id LIKE ? ORDER BY id DESC LIMIT 100", [reraId, like]),
    reg.pid ? query<RowDataPacket>("SELECT id, lat, lng, method, score, status, source_ref, evidence_json, created_at FROM location_candidates WHERE project_id = ? ORDER BY id DESC LIMIT 20", [reg.pid]) : Promise.resolve([] as RowDataPacket[]),
    query<RowDataPacket>(`SELECT * FROM research_findings WHERE (rera_id = ? ${devId ? "OR developer_id = ?" : ""}) AND review_status <> 'rejected' ORDER BY id DESC`, devId ? [reraId, devId] : [reraId]),
    devId ? query<RowDataPacket>("SELECT charge_id, lender, amount, created_on, status FROM promoter_charges WHERE developer_id = ?", [devId]) : Promise.resolve([] as RowDataPacket[]),
    devId ? query<RowDataPacket>("SELECT source_code, checked_at FROM legal_checks WHERE developer_id = ?", [devId]) : Promise.resolve([] as RowDataPacket[]),
  ]);
  // MahaRERA page sections stored since migration 046.
  const [landowners, nonCompliance, agents] = await Promise.all([
    query<RowDataPacket>("SELECT name, owner_type, share_type, source_file_id FROM rera_landowners WHERE rera_id = ? ORDER BY id", [reraId]),
    query<RowDataPacket>("SELECT complaint_no, applied_on, order_text, source_file_id FROM rera_non_compliance WHERE rera_id = ? ORDER BY applied_on, id", [reraId]),
    query<RowDataPacket>("SELECT agent_name, agent_rera_no, professional_type FROM rera_agents WHERE rera_id = ? ORDER BY id", [reraId]),
  ]);
  const d = details[0] ?? null;
  const verifiedFields = new Set(prov.filter((p) => Number(p.confidence_score ?? 0) >= 0.95).map((p) => `${p.entity_type}|${p.field_name}`));
  const srcOf = (entity: string, fieldsList: string[]): "verified" | "unverified" | "mixed" => {
    const v = fieldsList.filter((f) => verifiedFields.has(`${entity}|${f}`)).length;
    return v === 0 ? "unverified" : v === fieldsList.length ? "verified" : "mixed";
  };
  const fileLink = (fid: unknown) => (fid == null ? null : { fileId: Number(fid), url: `/api/admin/dd/files/${Number(fid)}` });
  const risk = await latestRisk(reraId);
  const report: RiskReport | null = risk?.report ?? null;
  // Public: complaints, appeals, court cases and research findings still pending staff review never leave this
  // module (only a "some records await review" flag does). The team sees them with their review status.
  const isPending = (r: RowDataPacket) => r.review_status === "pending";
  const lit = opts.team ? litigation : litigation.filter((l) => !isPending(l));
  const hiddenIn = (pred: (l: RowDataPacket) => boolean) => !opts.team && litigation.some((l) => pred(l) && isPending(l));
  const visibleFindings = opts.team ? findings : findings.filter((f) => !isPending(f));
  const complaintsRows = lit.filter((l) => l.forum === "maharera_complaint");
  const appealRows = lit.filter((l) => l.forum === "maharera_appeal");
  const isCourt = (l: RowDataPacket) => !["maharera_complaint", "maharera_appeal"].includes(l.forum);
  const courtRows = lit.filter(isCourt);
  const insolvencyRows = lit.filter((l) => (l.forum === "ibbi" || l.forum === "nclt") && l.review_status === "accepted");
  const complaintsHidden = hiddenIn((l) => l.forum === "maharera_complaint");
  const appealsHidden = hiddenIn((l) => l.forum === "maharera_appeal");
  const courtHidden = hiddenIn(isCourt);
  const sqm = (k: string) => (d?.[k] == null ? null : { sqm: Number(d[k]), sqft: sqmToSqft(Number(d[k])) });
  const pendingReviewNote = (rows: RowDataPacket[]) => rows.some((r) => r.review_status === "pending");
  // Non-compliance applications (MahaRERA page) are regulator records about an order: shown with the complaints.
  const nonComplianceRows = nonCompliance.map((n) => ({ complaintNo: (n.complaint_no as string | null) ?? null, appliedOn: n.applied_on ?? null, order: (n.order_text as string | null) ?? null, file: fileLink(n.source_file_id) }));
  // Legal history, title, approvals and encumbrance findings (research_findings) - public only once accepted.
  const legalFindings = visibleFindings
    .filter((f) => !["location_check", "court_search"].includes(String(f.finding_type)))
    .map((f) => ({ id: Number(f.id), type: String(f.finding_type), nature: String(f.nature), severity: String(f.severity), adverse: !!Number(f.adverse), title: String(f.title), detail: (f.detail as string | null) ?? null, sourceName: String(f.source_name), sourceUrl: (f.source_url as string | null) ?? null, fetchedAt: f.fetched_at, reviewStatus: String(f.review_status) }));

  const modules = {
    overview: ok({
      reraId, name: reg.project_name ?? reg.registered_name, registeredName: reg.registered_name, slug: reg.project_slug, status: reg.status,
      pageStatus: d?.project_status_text ?? null, projectType: reg.project_type_raw, promoter: reg.developer_name ?? reg.promoter_name_raw,
      registrationDate: reg.registration_date, originalCompletion: d?.original_completion ?? reg.original_completion, revisedCompletion: d?.revised_completion ?? reg.proposed_completion,
      totalUnits: reg.total_units, riskBand: report?.band ?? null, coverage: report?.coverage ?? null,
    }, "external"),
    sourceFiles: files.length
      ? ok(files.map((f) => ({ id: Number(f.id), name: String(f.rel_path).split("/").pop(), kind: f.kind, status: f.status, needsRecapture: !!Number(f.needs_recapture), recaptureReason: f.recapture_reason, processedAt: f.processed_at, verifiedFields: Number(f.verified), reviewFields: Number(f.review), url: `/api/admin/dd/files/${Number(f.id)}` })))
      : missing("No source files for this registration."),
    land: has(d, ["cts_survey_no", "land_area_sqm", "approved_layout_area_sqm"]) || landowners.length
      ? ok({
        ctsSurveyNo: d?.cts_survey_no ?? null, landArea: sqm("land_area_sqm"), approvedLayoutArea: sqm("approved_layout_area_sqm"), permissibleBuiltup: sqm("permissible_builtup_sqm"),
        sanctionedBuiltup: sqm("sanctioned_builtup_sqm"), rgOpenSpace: sqm("rg_open_space_sqm"), landownerTypes: d?.landowner_types ?? null,
        boundaries: { east: d?.boundary_east ?? null, west: d?.boundary_west ?? null, north: d?.boundary_north ?? null, south: d?.boundary_south ?? null },
        conveyance: { legalEntity: d?.conveyance_legal_entity ?? null, legalSociety: d?.conveyance_legal_society ?? null },
        landowners: landowners.map((l) => ({ name: l.name as string, type: (l.owner_type as string | null) ?? null, share: (l.share_type as string | null) ?? null, file: fileLink(l.source_file_id) })),
      }, srcOf("rera_project_details", ["cts_survey_no", "land_area_sqm"]))
      : missing(),
    address: has(d, ["address_line", "village", "locality", "pincode", "latitude"]) || reg.lat != null
      ? ok({
        addressLine: d?.address_line ?? null, street: d?.street ?? null, locality: d?.locality ?? null, village: d?.village ?? null, taluka: d?.taluka ?? reg.raw_taluka,
        district: d?.district ?? reg.raw_district, pincode: d?.pincode ?? reg.pincode, pageCoordinates: d?.latitude != null ? { lat: Number(d.latitude), lng: Number(d.longitude) } : null,
        mapLocation: reg.lat != null ? { lat: Number(reg.lat), lng: Number(reg.lng), status: reg.location_status } : null,
      }, srcOf("rera_project_details", ["address_line", "pincode"]))
      : missing(),
    promoter: reg.developer_name || persons.length || d?.promoter_type_text
      ? ok({
        name: reg.developer_name ?? reg.promoter_name_raw, type: d?.promoter_type_text ?? null, cinOrLlpin: reg.cin_or_llpin ?? null, gstin: (d?.promoter_gstin as string | null) ?? null, developerId: devId,
        persons: persons.map((p) => ({ name: p.name, designation: p.designation, din: p.din })),
        agents: agents.map((a) => ({ name: a.agent_name as string, reraNo: (a.agent_rera_no as string | null) ?? null, type: (a.professional_type as string | null) ?? null })),
      }, "mixed")
      : missing(),
    building: buildings.length
      ? ok(buildings.map((b) => ({ name: b.building_name, wing: b.wing, sanctionedFloors: num(b.sanctioned_floors), habitableFloors: num(b.habitable_floors), residentialUnits: num(b.residential_units), nonResidentialUnits: num(b.non_residential_units), totalUnits: num(b.total_units), ccIssuedUpto: b.cc_issued_upto })))
      : missing(),
    units: units.length || buildings.some((b) => b.total_units != null)
      ? ok({
        types: units.map((u) => ({ building: u.building_name, type: u.apartment_type, carpetArea: u.carpet_area_sqm == null ? null : { sqm: Number(u.carpet_area_sqm), sqft: sqmToSqft(Number(u.carpet_area_sqm)) }, count: num(u.total_units), booked: num(u.booked_units) })),
        perBuilding: buildings.filter((b) => b.total_units != null).map((b) => ({ building: b.building_name, wing: b.wing, residential: num(b.residential_units), nonResidential: num(b.non_residential_units), total: num(b.total_units) })),
      })
      : missing(),
    parking: parking.length ? ok(parking.map((p) => ({ building: p.building_name, type: p.parking_type, twoWheeler: num(p.two_wheeler), fourWheeler: num(p.four_wheeler), total: num(p.total), allotted: num(p.allotted) }))) : missing(),
    approvals: documents.some((x) => ["cc", "oc", "layout_plan", "sanctioned_plan"].includes(x.doc_category)) || d?.planning_authority
      ? ok({
        planningAuthority: d?.planning_authority ?? null, planningAuthorityFullName: d?.planning_authority_full_name ?? null,
        documents: documents.filter((x) => ["cc", "oc", "layout_plan", "sanctioned_plan", "registration_certificate"].includes(x.doc_category)).map((x) => ({ category: x.doc_category, name: x.doc_name, uploadedOn: x.uploaded_on, file: fileLink(x.source_file_id) })),
      })
      : missing(),
    technicalDocuments: documents.length
      ? ok(documents.map((x) => ({ id: Number(x.id), category: x.doc_category, type: x.doc_type_raw, name: x.doc_name, section: x.source_section, uploadedOn: x.uploaded_on, sourceUrl: x.source_url, file: fileLink(x.source_file_id) })))
      : missing(),
    complaints: complaintsRows.length || complaintsHidden || nonComplianceRows.length
      ? ok({ rows: complaintsRows.map((l) => ({ id: Number(l.id), caseNo: l.case_no, date: l.filing_date, parties: l.parties, status: l.status, note: l.summary, reviewStatus: l.review_status, file: fileLink(l.source_file_id) })), pendingReview: pendingReviewNote(complaintsRows), hiddenPending: complaintsHidden, nonCompliance: nonComplianceRows })
      : files.length ? ok({ rows: [], pendingReview: false, hiddenPending: false, nonCompliance: nonComplianceRows }) : missing(),
    appeals: appealRows.length || appealsHidden
      ? ok({ rows: appealRows.map((l) => ({ id: Number(l.id), caseNo: l.case_no, date: l.filing_date, parties: l.parties, status: l.status, note: l.summary, reviewStatus: l.review_status, file: fileLink(l.source_file_id) })), pendingReview: pendingReviewNote(appealRows), hiddenPending: appealsHidden })
      : files.length ? ok({ rows: [], pendingReview: false, hiddenPending: false }) : missing(),
    legalRecords: courtRows.length || legalAccepted.length || courtHidden
      ? ok({
        litigationDeclared: d?.litigation_declared == null ? null : !!Number(d.litigation_declared),
        rows: courtRows.map((l) => ({ id: Number(l.id), forum: l.forum, caseNo: l.case_no, caseType: l.case_type, status: l.status, summary: l.summary, sourceUrl: l.source_url, reviewStatus: l.review_status, entryKind: l.entry_kind, file: fileLink(l.source_file_id) })),
        screenedSources: legalAccepted.map((c) => ({ source: c.source_code, checkedAt: c.checked_at })),
        courtSearches: visibleFindings.filter((f) => f.finding_type === "court_search").map((f) => ({ title: f.title, detail: f.detail, sourceUrl: f.source_url, sourceName: f.source_name, fetchedAt: f.fetched_at, reviewStatus: f.review_status })),
        findings: legalFindings,
        hiddenPending: courtHidden,
      }, "external")
      : d?.litigation_declared != null || visibleFindings.some((f) => f.finding_type === "court_search") || legalFindings.length
        ? ok({
          litigationDeclared: d?.litigation_declared == null ? null : !!Number(d.litigation_declared), rows: [], screenedSources: [],
          courtSearches: visibleFindings.filter((f) => f.finding_type === "court_search").map((f) => ({ title: f.title, detail: f.detail, sourceUrl: f.source_url, sourceName: f.source_name, fetchedAt: f.fetched_at, reviewStatus: f.review_status })),
          findings: legalFindings,
          hiddenPending: false,
        })
        : missing(),
    insolvency: legalAccepted.length || insolvencyRows.length
      ? ok({ records: insolvencyRows.map((l) => ({ forum: l.forum, caseNo: l.case_no, caseType: l.case_type, status: l.status, sourceUrl: l.source_url })), screened: legalAccepted.map((c) => ({ source: c.source_code, checkedAt: c.checked_at })), charges: charges.map((c) => ({ chargeId: c.charge_id, lender: c.lender, amount: num(c.amount), createdOn: c.created_on, status: c.status })) }, "external")
      : missing("Promoter not screened against IBBI / NCLT yet."),
    encumbrances: d?.has_financial_encumbrance != null || enc.length
      ? ok({ declared: d?.has_financial_encumbrance == null ? null : !!Number(d.has_financial_encumbrance), rows: enc.map((e) => ({ assetDetails: e.asset_details, lender: e.lender, chargeHolder: e.charge_holder, securedAmount: num(e.secured_amount), availableInCersai: e.available_in_cersai == null ? null : !!Number(e.available_in_cersai), file: fileLink(e.source_file_id) })), bank: d?.bank_name ? { name: d.bank_name, ifsc: d.bank_ifsc } : null })
      : missing(),
    locationIntelligence: candidates.length || reg.lat != null || visibleFindings.some((f) => f.finding_type === "location_check")
      ? ok({
        status: reg.location_status, candidates: candidates.map((c) => ({ id: Number(c.id), lat: Number(c.lat), lng: Number(c.lng), method: c.method, score: Number(c.score), status: c.status, sourceRef: c.source_ref })),
        checks: visibleFindings.filter((f) => f.finding_type === "location_check").map((f) => ({ title: f.title, detail: f.detail, reviewStatus: f.review_status })), crz: null, flood: null,
      }, "external")
      : missing(),
    riskAssessment: report ? ok(opts.team ? { ...publicRiskView(report), totalScore: report.totalScore, categories: report.categories, computedAt: risk!.computedAt, version: risk!.version } : publicRiskView(report), "mixed") : missing("Risk assessment not computed yet."),
    buyerDueDiligence: report ? ok({ buyerActions: report.buyerActions, missingDocuments: report.missingDocuments, manualReview: opts.team ? report.manualReview : undefined }, "mixed") : missing("Risk assessment not computed yet."),
    // The verdict is team-only unless an admin made module 15 public (lib/access, opts.verdict). The public copy never
    // carries the manual-review list (buyerDueDiligence above) or anything pending review.
    finalRecommendation: !opts.team && !opts.verdict ? missing("Team only.") : report
      ? ok({ verdict: report.verdict, reasons: report.verdictReasons, dealBreakers: report.dealBreakers, criticalIssues: report.criticalIssues, rankedRisks: report.rankedRisks, positives: report.positives, financialRisks: report.financialRisks, legalRisks: report.legalRisks, score: report.totalScore, band: report.band, coverage: report.coverage }, "mixed")
      : missing("Risk assessment not computed yet."),
    sourcesAudit: ok({
      provenance: prov.map((p) => ({ entity: p.entity_type, entityId: p.entity_id, field: p.field_name, sourceType: p.source_type, file: fileLink(p.source_file_id), tile: p.source_tile, sourceName: p.source_name, sourceRef: p.source_ref, confidence: p.confidence_score == null ? p.confidence : Number(p.confidence_score), retrievedAt: p.retrieved_at })),
      conflicts: conflicts.map((c) => ({ id: Number(c.id), entity: c.entity, field: c.field, valueA: c.value_a, sourceA: c.source_a, valueB: c.value_b, sourceB: c.source_b, resolution: c.resolution, createdAt: c.created_at })),
      history: history.map((h) => ({ entity: h.entity, entityId: h.entity_id, field: h.field, oldValue: h.old_value, newValue: h.new_value, source: h.source, changedAt: h.changed_at })),
      findings: visibleFindings.filter((f) => f.finding_type !== "location_check").map((f) => ({ id: Number(f.id), type: f.finding_type, nature: f.nature, severity: f.severity, title: f.title, detail: f.detail, sourceUrl: f.source_url, sourceName: f.source_name, fetchedAt: f.fetched_at, reviewStatus: f.review_status })),
    }, "external"),
  } satisfies Record<(typeof DOSSIER_MODULES)[number], Module<unknown>>;
  // Reference documents (migration 047): team only, never part of the public dossier. Files open through the audited,
  // rate-limited /api/admin/dd/files/:id route (agent+).
  const referenceDocs = opts.team
    ? (await query<RowDataPacket>(
        `SELECT d.id, d.source_file_id, d.category, d.title, d.doc_date, d.summary, sf.ext
           FROM project_reference_docs d JOIN source_files sf ON sf.id = d.source_file_id
          WHERE d.rera_id = ? AND sf.status <> 'missing'
          ORDER BY FIELD(d.category, 'litigation','title','approval','declaration','progress','agreement','technical','other'), d.doc_date IS NULL, d.doc_date DESC, d.id`, [reraId],
      ).catch(() => [] as RowDataPacket[])).map((r) => ({
        id: Number(r.id), fileId: Number(r.source_file_id), category: r.category as string, title: r.title as string,
        date: r.doc_date ? String(r.doc_date instanceof Date ? r.doc_date.toISOString().slice(0, 10) : r.doc_date).slice(0, 10) : null,
        summary: (r.summary as string | null) ?? null, ext: (r.ext as string) || "",
      }))
    : [];
  return { reraId, projectId: num(reg.pid), modules, referenceDocs };
}
export type ProjectDossier = NonNullable<Awaited<ReturnType<typeof getProjectDossier>>>;

/** Data of the public overview module (module 1): registration facts only, no other module is queried. */
export type PublicOverview = Extract<ProjectDossier["modules"]["overview"], { status: "ok" }>["data"];

/**
 * The overview module alone, for public visitors when every other module is locked (lib/access): one registration
 * query (plus the latest risk band only when `withRisk`), instead of the full 20-module dossier.
 */
export async function getPublicProjectOverview(reraIdRaw: string, opts: { withRisk?: boolean } = {}): Promise<Module<PublicOverview> | null> {
  const reraId = reraIdRaw.trim().toUpperCase();
  const [reg] = await query<RowDataPacket>(
    `SELECT r.rera_id, r.registered_name, r.status, r.project_type_raw, r.promoter_name_raw, r.registration_date, r.original_completion,
            r.proposed_completion, r.total_units, p.name project_name, p.slug project_slug, d.legal_name developer_name,
            pd.project_status_text, pd.original_completion d_original, pd.revised_completion d_revised
       FROM rera_registrations r LEFT JOIN projects p ON p.id = r.project_id LEFT JOIN developers d ON d.id = r.developer_id
       LEFT JOIN rera_project_details pd ON pd.rera_id = r.rera_id
      WHERE r.rera_id = ?`, [reraId],
  );
  if (!reg) return null;
  const report = opts.withRisk ? (await latestRisk(reraId))?.report ?? null : null;
  return ok({
    reraId, name: reg.project_name ?? reg.registered_name, registeredName: reg.registered_name, slug: reg.project_slug, status: reg.status,
    pageStatus: reg.project_status_text ?? null, projectType: reg.project_type_raw, promoter: reg.developer_name ?? reg.promoter_name_raw,
    registrationDate: reg.registration_date, originalCompletion: reg.d_original ?? reg.original_completion, revisedCompletion: reg.d_revised ?? reg.proposed_completion,
    totalUnits: reg.total_units, riskBand: report?.band ?? null, coverage: report?.coverage ?? null,
  } as PublicOverview, "external");
}

/** Latest stored assessment. Team: full report (verdict included). Public: bands, coverage and cited findings only. */
export async function getRiskAssessment(reraId: string, opts: { team: boolean } = { team: false }) {
  const r = await latestRisk(reraId.trim().toUpperCase());
  if (!r) return null;
  return opts.team
    ? { team: true as const, version: r.version, computedAt: r.computedAt, report: r.report }
    : { team: false as const, version: r.version, computedAt: r.computedAt, view: publicRiskView(r.report) };
}
