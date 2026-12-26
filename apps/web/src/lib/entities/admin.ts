import "server-only";
import { query } from "../db";
import { riskFlagsFromColumn } from "./risk";
import { createLicensedProvider } from "./registry";

export type PromoterFilter = "all" | "company" | "llp" | "grouped" | "risk" | "registry_done";
const FILTER_SQL: Record<PromoterFilter, string> = {
  all: "1=1",
  company: "d.promoter_type = 'company'",
  llp: "d.promoter_type = 'llp'",
  grouped: "d.group_id IS NOT NULL",
  risk: "d.risk_flags IS NOT NULL",
  registry_done: "d.registry_status = 'done'",
};

export type PromoterRow = {
  id: number; legal_name: string; promoter_type: string | null; cin_or_llpin: string | null; registry_status: string;
  risk_flags: string | null; group_id: number | null; group_name: string | null; projects: number;
};

export const PAGE_SIZE = 50;

export const PROMOTER_TYPES = ["company", "llp", "partnership", "proprietorship", "individual", "government", "trust", "society", "other"] as const;
export const REGISTRY_STATUSES = ["pending", "done", "not_found", "not_applicable", "blocked"] as const;
export const PROMOTER_SORTS: Record<string, string> = { projects: "projects", name: "d.legal_name", id: "d.id" };

/** Optional table filters (Admin → Promoters filter bar). Absent = previous behaviour. */
export type PromoterExtra = {
  type?: string | null; registry?: string | null; minProjects?: number | null; maxProjects?: number | null;
  sort?: string | null; dir?: "asc" | "desc";
};

/** Search by name (LIKE), exact CIN/LLPIN, exact RERA number or #id. */
export async function searchPromoters(q: string, filter: PromoterFilter, page = 1, extra: PromoterExtra = {}): Promise<PromoterRow[]> {
  const params: unknown[] = [];
  const where = [FILTER_SQL[filter] ?? "1=1"];
  if (extra.type && (PROMOTER_TYPES as readonly string[]).includes(extra.type)) {
    where.push("d.promoter_type = ?");
    params.push(extra.type);
  }
  if (extra.registry && (REGISTRY_STATUSES as readonly string[]).includes(extra.registry)) {
    where.push("d.registry_status = ?");
    params.push(extra.registry);
  }
  const PROJ = "(SELECT COUNT(*) FROM rera_registrations r3 WHERE r3.developer_id = d.id)";
  if (extra.minProjects != null) {
    where.push(`${PROJ} >= ?`);
    params.push(extra.minProjects);
  }
  if (extra.maxProjects != null) {
    where.push(`${PROJ} <= ?`);
    params.push(extra.maxProjects);
  }
  const sortCol = (extra.sort && PROMOTER_SORTS[extra.sort]) || null;
  const order = sortCol ? `${sortCol} ${extra.dir === "asc" ? "ASC" : "DESC"}, d.id` : "projects DESC, d.legal_name";
  const t = q.trim();
  if (t) {
    const like = `%${t.replace(/[%_\\]/g, "\\$&")}%`;
    const idm = t.match(/^#?(\d{1,9})$/);
    where.push(`(d.legal_name LIKE ? OR d.cin_or_llpin = ? OR EXISTS (SELECT 1 FROM rera_registrations r2 WHERE r2.developer_id = d.id AND r2.rera_id = ?)${idm ? " OR d.id = ?" : ""})`);
    params.push(like, t.toUpperCase(), t.toUpperCase());
    if (idm) params.push(Number(idm[1]));
  }
  const rows = await query<PromoterRow>(
    `SELECT d.id, d.legal_name, d.promoter_type, d.cin_or_llpin, d.registry_status, d.risk_flags, d.group_id, g.name group_name,
            (SELECT COUNT(*) FROM rera_registrations r WHERE r.developer_id = d.id) projects
       FROM developers d LEFT JOIN developer_groups g ON g.id = d.group_id
      WHERE ${where.join(" AND ")}
      ORDER BY ${order} LIMIT ? OFFSET ?`,
    [...params, PAGE_SIZE, (Math.max(1, page) - 1) * PAGE_SIZE],
  );
  return rows.map((r) => ({ ...r, id: Number(r.id), group_id: r.group_id == null ? null : Number(r.group_id), projects: Number(r.projects) }));
}

export async function promoterCounts() {
  const [c] = await query<{ total: number; company: number; llp: number; grouped: number; risk: number; registry_done: number; groups: number; entities: number }>(
    `SELECT COUNT(*) total, SUM(promoter_type = 'company') company, SUM(promoter_type = 'llp') llp, SUM(group_id IS NOT NULL) grouped,
            SUM(risk_flags IS NOT NULL) risk, SUM(registry_status = 'done') registry_done,
            (SELECT COUNT(*) FROM resolver_groups) groups, (SELECT COUNT(DISTINCT entity_key) FROM promoter_entities) entities
       FROM developers`,
  );
  const [run] = await query<{ id: number; finished_at: string | null; stats_json: string | null }>(
    "SELECT id, finished_at, stats_json FROM entity_resolution_runs WHERE dry_run = 0 AND finished_at IS NOT NULL ORDER BY id DESC LIMIT 1",
  );
  const n = (v: unknown) => Number(v ?? 0);
  return {
    total: n(c?.total), company: n(c?.company), llp: n(c?.llp), grouped: n(c?.grouped), risk: n(c?.risk), registryDone: n(c?.registry_done),
    groups: n(c?.groups), entities: n(c?.entities), lastRun: run ? { id: Number(run.id), finishedAt: run.finished_at } : null,
  };
}

export type EvidenceJson = { method?: string; kind?: string; confidence?: number; run_id?: number; evidence?: { type: string; value: string; confidence?: number; developer_ids: number[] }[] };

export async function getPromoter(id: number) {
  const [d] = await query<{
    id: number; legal_name: string; slug: string; promoter_type: string | null; cin_or_llpin: string | null; pan_masked: string | null;
    incorporation_date: string | null; roc: string | null; authorised_capital: number | null; paid_up_capital: number | null; company_status: string | null;
    last_agm_date: string | null; registered_address: string | null; website: string | null; risk_flags: string | null; registry_status: string;
    group_id: number | null; group_match_method: string | null; group_match_confidence: string | null;
    group_name: string | null; group_slug: string | null; evidence: string | null; resolver_kind: string | null;
    entity_key: string | null; canonical_name: string | null; normalised_name: string | null;
  }>(
    `SELECT d.id, d.legal_name, d.slug, d.promoter_type, d.cin_or_llpin, d.pan_masked, d.incorporation_date, d.roc, d.authorised_capital, d.paid_up_capital,
            d.company_status, d.last_agm_date, d.registered_address, d.website, d.risk_flags, d.registry_status,
            d.group_id, d.group_match_method, d.group_match_confidence, g.name group_name, g.slug group_slug, g.linking_evidence_json evidence, rg.kind resolver_kind,
            pe.entity_key, pe.canonical_name, pe.normalised_name
       FROM developers d
       LEFT JOIN developer_groups g ON g.id = d.group_id
       LEFT JOIN resolver_groups rg ON rg.group_id = d.group_id
       LEFT JOIN promoter_entities pe ON pe.developer_id = d.id
      WHERE d.id = ?`,
    [id],
  );
  if (!d) return null;
  const [projects, groupMembers, variants, directors, charges, provenance, history, identifiers] = await Promise.all([
    query<{ rera_id: string; registered_name: string; status: string; registration_date: string | null; district: string | null; project_id: number | null; role: string }>(
      `SELECT r.rera_id, r.registered_name, r.status, r.registration_date, r.raw_district district, r.project_id, COALESCE(pp.role, 'promoter') role
         FROM rera_registrations r LEFT JOIN promoter_projects pp ON pp.rera_id = r.rera_id AND pp.developer_id = ?
        WHERE r.developer_id = ? OR pp.developer_id = ?
        GROUP BY r.rera_id ORDER BY r.registration_date DESC LIMIT 500`,
      [id, id, id],
    ),
    d.group_id
      ? query<{ id: number; legal_name: string; promoter_type: string | null; cin_or_llpin: string | null; projects: number }>(
          `SELECT x.id, x.legal_name, x.promoter_type, x.cin_or_llpin, (SELECT COUNT(*) FROM rera_registrations r WHERE r.developer_id = x.id) projects
             FROM developers x WHERE x.group_id = ? ORDER BY projects DESC, x.id LIMIT 200`,
          [d.group_id],
        )
      : Promise.resolve([]),
    d.entity_key
      ? query<{ id: number; legal_name: string }>("SELECT x.id, x.legal_name FROM promoter_entities pe JOIN developers x ON x.id = pe.developer_id WHERE pe.entity_key = ? AND x.id <> ? ORDER BY x.id LIMIT 50", [d.entity_key, id])
      : Promise.resolve([]),
    query<{ din: string; name: string; designation: string | null; appointed_on: string | null; ceased_on: string | null }>(
      "SELECT pd.din, dr.name, pd.designation, pd.appointed_on, pd.ceased_on FROM promoter_directors pd JOIN directors dr ON dr.din = pd.din WHERE pd.developer_id = ? ORDER BY pd.ceased_on IS NOT NULL, dr.name",
      [id],
    ),
    query<{ id: number; charge_id: string | null; lender: string | null; amount: number | null; created_on: string | null; status: string }>(
      "SELECT id, charge_id, lender, amount, created_on, status FROM promoter_charges WHERE developer_id = ? ORDER BY status = 'open' DESC, created_on DESC",
      [id],
    ),
    query<{ field_name: string; confidence: string; confidence_score: string | null; extraction_method: string | null; source_name: string | null; source_ref: string | null; retrieved_at: string; email: string | null }>(
      `SELECT f.field_name, f.confidence, f.confidence_score, f.extraction_method, f.source_name, f.source_ref, f.retrieved_at, COALESCE(u.email, u.phone) AS email
         FROM field_provenance f LEFT JOIN users u ON u.id = f.verified_by
        WHERE f.entity_type = 'developer' AND f.entity_id = ? AND f.is_current = 1 ORDER BY f.field_name`,
      [String(id)],
    ),
    query<{ field: string; old_value: string | null; new_value: string | null; source: string | null; changed_at: string; email: string | null }>(
      `SELECT h.field, h.old_value, h.new_value, h.source, h.changed_at, COALESCE(u.email, u.phone) AS email FROM record_history h LEFT JOIN users u ON u.id = h.changed_by
        WHERE h.entity = 'developer' AND h.entity_id = ? ORDER BY h.id DESC LIMIT 50`,
      [String(id)],
    ),
    query<{ kind: string; value: string; source_note: string; confidence: string; created_at: string }>(
      "SELECT kind, value, source_note, confidence, created_at FROM promoter_identifiers WHERE developer_id = ? ORDER BY id",
      [id],
    ),
  ]);
  let evidence: EvidenceJson | null = null;
  try {
    evidence = d.evidence ? (JSON.parse(d.evidence) as EvidenceJson) : null;
  } catch {
    evidence = null;
  }
  return {
    ...d,
    id: Number(d.id),
    group_id: d.group_id == null ? null : Number(d.group_id),
    riskFlags: riskFlagsFromColumn(d.risk_flags),
    evidence,
    projects,
    groupMembers: groupMembers.map((m) => ({ ...m, id: Number(m.id), projects: Number(m.projects) })),
    variants: variants.map((v) => ({ ...v, id: Number(v.id) })),
    directors,
    charges: charges.map((c) => ({ ...c, id: Number(c.id), amount: c.amount == null ? null : Number(c.amount) })),
    provenance,
    history,
    identifiers,
    firstRegistration: projects.reduce<string | null>((m, p) => (p.registration_date && (!m || p.registration_date < m) ? p.registration_date : m), null),
  };
}

/** Whether a licensed MCA provider is configured (never exposes the key). */
export function licensedProviderEnabled() {
  try {
    return createLicensedProvider().enabled();
  } catch {
    return false;
  }
}
