import "server-only";
/**
 * Read model for the enriched project / promoter profile (spec: prompt/rera_enrichment_multi_agent_prompt.md).
 *
 * Public-safety rules enforced here, not in the UI:
 *   - documents: metadata only; `text_extracted` and `stored_path` are never selected
 *   - litigation: only review_status = 'accepted', or match_confidence ≥ 0.7 and not rejected; parties are not exposed
 *   - market listings: only source_kind licensed_feed / manual
 *   - assets: only is_public = 1
 *   - directors: name, DIN, designation only (current appointments)
 * Every section carries provenance (source name, fetched-at, confidence) where the pipeline recorded it.
 * Each section query is isolated: a failure (e.g. schema drift while other agents migrate) empties that section
 * and is logged, so the public page never breaks.
 */
import { query } from "./db";
import { evaluate, FORUM_SOURCE, loadQualityInputs, SCREENED_STATUSES, type QueryFn } from "./quality/load";
import { evidenceDins, parseRiskFlags, summariseLinkingEvidence } from "./quality/labels";
import type { Issue } from "./quality/rules";
import type { Component } from "./quality/score";
import { displayName } from "./format";

export type Provenance = {
  sourceName: string;
  sourceUrl: string | null;
  fetchedAt: string | null;
  /** 0–1 when recorded. */
  confidence: number | null;
  /** verified / indicative / estimated / unavailable when recorded. */
  confidenceLabel: string | null;
  method: string | null;
};

export type SectionKey =
  | "details" | "buildings" | "unitTypes" | "parking" | "professionals" | "agents" | "documents"
  | "qpr" | "litigation" | "market" | "location" | "assets" | "promoter";

type Row = Record<string, unknown>;
const num = (v: unknown): number | null => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const str = (v: unknown): string | null => (v == null || v === "" ? null : String(v));
const bool = (v: unknown): boolean | null => (v == null ? null : Number(v) === 1);
const ph = (xs: unknown[]) => xs.map(() => "?").join(",");
const q: QueryFn = <T,>(sql: string, params: unknown[] = []) => query<T>(sql, params);

async function safe<T>(label: string, p: Promise<T>, fallback: T): Promise<T> {
  try {
    return await p;
  } catch (e) {
    console.error(`[profile] ${label} failed: ${(e as Error).message}`);
    return fallback;
  }
}

const CONF_SCORE: Record<string, number> = { verified: 1, indicative: 0.7, estimated: 0.4 };

/** field_provenance.entity_type → section (names vary by agent; matched by keyword). */
function sectionOfEntityType(t: string): SectionKey {
  const s = t.toLowerCase();
  if (s.includes("building")) return "buildings";
  if (s.includes("unit")) return "unitTypes";
  if (s.includes("parking")) return "parking";
  if (s.includes("professional")) return "professionals";
  if (s.includes("agent")) return "agents";
  if (s.includes("document")) return "documents";
  if (s.includes("qpr")) return "qpr";
  if (s.includes("litigation")) return "litigation";
  if (s.includes("market") || s.includes("listing")) return "market";
  if (s.includes("location") || s.includes("poi")) return "location";
  if (s.includes("asset") || s.includes("media")) return "assets";
  return "details";
}

/** Spec agent per section (pipeline_jobs.agent) — used when no field_provenance row exists. */
const SECTION_AGENT: Record<SectionKey, string[]> = {
  details: ["A"], buildings: ["A"], unitTypes: ["A"], parking: ["A"], professionals: ["A"], agents: ["A"], documents: ["A", "B"],
  qpr: ["B"], litigation: ["E"], market: ["F"], location: ["H"], assets: ["G"], promoter: ["C", "D"],
};

type ProvRow = { entity_type: string; entity_id: string; field_name: string; source_name: string | null; source_ref: string | null; retrieved_at: string | null; confidence: string | null; confidence_score: string | null; extraction_method: string | null };
type JobRow = { entity_id: string; agent: string; source: string; source_name: string | null; base_url: string | null; status: string; finished_at: string | null };

function provFromField(r: ProvRow): Provenance {
  const score = num(r.confidence_score);
  return {
    sourceName: r.source_name ?? "Recorded source",
    sourceUrl: r.source_ref && /^https?:/.test(r.source_ref) ? r.source_ref : null,
    fetchedAt: r.retrieved_at,
    confidence: score ?? (r.confidence ? CONF_SCORE[r.confidence] ?? null : null),
    confidenceLabel: r.confidence,
    method: r.extraction_method,
  };
}

function provFromJob(j: JobRow): Provenance {
  return { sourceName: j.source_name ?? j.source, sourceUrl: j.base_url, fetchedAt: j.finished_at, confidence: null, confidenceLabel: null, method: null };
}

/* ------------------------------------------------------------------------------------------------ */

export type ProfileDetails = {
  reraId: string;
  planningAuthority: string | null;
  landAreaSqm: number | null;
  approvedLayoutAreaSqm: number | null;
  permissibleBuiltupSqm: number | null;
  sanctionedBuiltupSqm: number | null;
  rgOpenSpaceSqm: number | null;
  addressLine: string | null;
  village: string | null;
  ctsSurveyNo: string | null;
  boundaries: { east: string | null; west: string | null; north: string | null; south: string | null };
  latitude: number | null;
  longitude: number | null;
  extensionCount: number | null;
  litigationDeclared: boolean | null;
  investorOtherThanPromoter: boolean | null;
  bankName: string | null;
  hasFinancialEncumbrance: boolean | null;
  lastReraUpdate: string | null;
  /** Completion dates as shown on the MahaRERA page (migration 014), when captured. */
  originalCompletion: string | null;
  revisedCompletion: string | null;
  fieldProvenance: Record<string, Provenance>;
  provenance: Provenance | null;
};

export type ProfileBuilding = { reraId: string; buildingName: string; wing: string | null; sanctionedFloors: number | null; habitableFloors: number | null; residentialUnits: number | null; nonResidentialUnits: number | null; totalUnits: number | null; ccIssuedUpto: string | null; ocStatus: string | null };
export type ProfileUnitType = { reraId: string; buildingName: string | null; apartmentType: string; carpetAreaSqm: number | null; carpetAreaSqft: number | null; totalUnits: number | null; bookedUnits: number | null; availableUnits: number | null };
export type ProfileParking = { reraId: string; buildingName: string | null; parkingType: string; twoWheeler: number | null; fourWheeler: number | null; total: number | null; allotted: number | null };
export type ProfileProfessional = { reraId: string; role: string; name: string; registrationNo: string | null };
export type ProfileAgent = { reraId: string; agentName: string; agentReraNo: string | null };
export type ProfileDocument = { id: number; reraId: string; category: string; name: string; uploadedOn: string | null; sourceUrl: string | null; hasStoredCopy: boolean; status: string };
export type ProfileQpr = { reraId: string; quarter: string; constructionPct: number | null; unitsBooked: number | null; fundsUtilised: number | null; sourceDoc: { name: string; url: string | null; uploadedOn: string | null } | null };
export type ProfileLitigation = { id: number; reraId: string | null; developerId: number | null; forum: string; caseNo: string; filingDate: string | null; status: string | null; nextDate: string | null; matchMethod: string; matchConfidence: number; reviewStatus: string; sourceUrl: string | null; recordedAt: string | null };
export type LitigationScreening = {
  screened: boolean;
  asOf: string | null;
  sources: Array<{ code: string; name: string; status: string; checkedAt: string | null }>;
};
export type ProfileMarketListing = { reraId: string; portal: string; listingUrl: string | null; configLabel: string | null; carpetSqftClaimed: number | null; priceMin: number | null; priceMax: number | null; pricePerSqft: number | null; possessionClaimed: string | null; amenities: string[]; sourceKind: string; reraVerifiedOnPage: boolean; fetchedAt: string };
export type ProfileLocation = { reraId: string; poiType: string; poiName: string | null; distanceM: number; source: string; sourceRef: string | null; computedAt: string | null };
export type ProfileAsset = { id: number; kind: string; assetType: string | null; url: string; width: number | null; height: number | null; attribution: string | null; rightsHolder: string | null; rights: string; sourceName: string | null; fetchedAt: string | null; isPrimary: boolean };
export type ProfileDirector = { name: string; din: string; designation: string | null };
export type ProfileGroup = { id: number; name: string; slug: string; website: string | null; evidence: string[]; members: Array<{ name: string; slug: string }> };
export type PromoterRegistry = {
  id: number;
  slug: string;
  name: string;
  legalName: string;
  role: string;
  promoterType: string | null;
  cinOrLlpin: string | null;
  incorporationDate: string | null;
  roc: string | null;
  companyStatus: string | null;
  registeredAddress: string | null;
  website: string | null;
  authorisedCapital: number | null;
  paidUpCapital: number | null;
  lastAgmDate: string | null;
  registryStatus: string;
  riskFlags: string[];
  openCharges: number;
  logo: { url: string; width: number | null; height: number | null } | null;
  directors: ProfileDirector[];
  group: ProfileGroup | null;
  provenance: Provenance | null;
  fieldProvenance: Record<string, Provenance>;
};
export type ProfileQuality = { reraId: string; score: number; components: Component[]; issues: Issue[]; storedAt: string | null };

export type ProjectProfile = {
  reraIds: string[];
  projectIds: number[];
  details: ProfileDetails[];
  buildings: ProfileBuilding[];
  unitTypes: ProfileUnitType[];
  parking: ProfileParking[];
  professionals: ProfileProfessional[];
  agents: ProfileAgent[];
  documents: ProfileDocument[];
  qpr: ProfileQpr[];
  litigation: ProfileLitigation[];
  litigationScreening: LitigationScreening;
  market: ProfileMarketListing[];
  location: ProfileLocation[];
  assets: ProfileAsset[];
  promoters: PromoterRegistry[];
  quality: ProfileQuality[];
  /** Section-level provenance (newest field_provenance row, else the newest finished pipeline job). */
  provenance: Partial<Record<SectionKey, Provenance>>;
};

/* ------------------------------------------------------------------------------------------------ */

async function storageUrl(key: string | null, external: string | null): Promise<string> {
  if (key) {
    const { publicUrl } = await import("./storage");
    return publicUrl(key);
  }
  return external ?? "";
}

/** Promoter registry data for developer ids (used by the project and developer pages). */
export async function getPromoterRegistry(devIds: number[], roles: Map<number, string> = new Map()): Promise<PromoterRegistry[]> {
  if (!devIds.length) return [];
  const D = ph(devIds);
  const [devs, directors, charges, prov, jobs] = await Promise.all([
    q<Row>(
      `SELECT d.id, d.slug, d.legal_name, d.promoter_type, d.cin_or_llpin, DATE_FORMAT(d.incorporation_date,'%Y-%m-%d') incorporation_date, d.roc,
              d.company_status, d.registered_address, d.website, d.authorised_capital, d.paid_up_capital, DATE_FORMAT(d.last_agm_date,'%Y-%m-%d') last_agm_date,
              d.registry_status, d.risk_flags, d.logo_asset_id, d.group_id, g.name group_name, g.slug group_slug, g.website group_website,
              g.linking_evidence_json, g.logo_media_id
         FROM developers d LEFT JOIN developer_groups g ON g.id = d.group_id WHERE d.id IN (${D})`,
      devIds,
    ),
    safe("directors", q<Row>(
      `SELECT pd.developer_id, di.name, di.din, pd.designation FROM promoter_directors pd JOIN directors di ON di.din = pd.din
        WHERE pd.developer_id IN (${D}) AND pd.ceased_on IS NULL ORDER BY pd.appointed_on IS NULL, pd.appointed_on, di.name`,
      devIds,
    ), [] as Row[]),
    safe("charges", q<Row>(`SELECT developer_id, COUNT(*) n FROM promoter_charges WHERE developer_id IN (${D}) AND status = 'open' GROUP BY developer_id`, devIds), [] as Row[]),
    safe("promoter provenance", q<ProvRow>(
      `SELECT fp.entity_type, fp.entity_id, fp.field_name, COALESCE(fp.source_name, s.name) source_name, fp.source_ref,
              DATE_FORMAT(fp.retrieved_at,'%Y-%m-%d') retrieved_at, fp.confidence, fp.confidence_score, fp.extraction_method
         FROM field_provenance fp LEFT JOIN sources s ON s.id = fp.source_id
        WHERE fp.is_current = 1 AND (fp.entity_type LIKE '%developer%' OR fp.entity_type LIKE '%promoter%') AND fp.entity_id IN (${D})
        ORDER BY fp.retrieved_at DESC`,
      devIds.map(String),
    ), [] as ProvRow[]),
    safe("promoter jobs", q<JobRow>(
      `SELECT pj.entity_id, pj.agent, pj.source, sr.name source_name, sr.base_url, pj.status, DATE_FORMAT(pj.finished_at,'%Y-%m-%d') finished_at
         FROM pipeline_jobs pj LEFT JOIN source_registry sr ON sr.code = pj.source
        WHERE pj.entity_type = 'promoter' AND pj.entity_id IN (${D}) AND pj.agent IN ('C','D') AND pj.status IN ('done','partial')
        ORDER BY pj.finished_at DESC`,
      devIds.map(String),
    ), [] as JobRow[]),
  ]);

  const groupIds = [...new Set(devs.map((d) => num(d.group_id)).filter((x): x is number => x != null))];
  const members = groupIds.length
    ? await safe("group members", q<Row>(`SELECT group_id, legal_name, slug FROM developers WHERE group_id IN (${ph(groupIds)}) ORDER BY legal_name LIMIT 200`, groupIds), [] as Row[])
    : [];
  const dins = [...new Set(devs.flatMap((d) => evidenceDins(str(d.linking_evidence_json))))];
  const dinNames = dins.length
    ? new Map((await safe("evidence directors", q<Row>(`SELECT din, name FROM directors WHERE din IN (${ph(dins)})`, dins), [] as Row[])).map((r) => [String(r.din), String(r.name)]))
    : new Map<string, string>();
  const evidenceDevIds = [...new Set(devs.flatMap((d) => {
    try {
      const v = JSON.parse(String(d.linking_evidence_json ?? "null")) as { evidence?: Array<{ developer_ids?: unknown[] }> } | null;
      return (v?.evidence ?? []).flatMap((e) => (Array.isArray(e.developer_ids) ? e.developer_ids.map(Number) : []));
    } catch {
      return [];
    }
  }).filter((x) => Number.isFinite(x)))].slice(0, 500);
  const devNames = evidenceDevIds.length
    ? new Map((await safe("evidence developers", q<Row>(`SELECT id, legal_name FROM developers WHERE id IN (${ph(evidenceDevIds)})`, evidenceDevIds), [] as Row[])).map((r) => [Number(r.id), displayName(String(r.legal_name))]))
    : new Map<number, string>();
  const logoIds = [...new Set(devs.flatMap((d) => [num(d.logo_asset_id), num(d.logo_media_id)]).filter((x): x is number => x != null))];
  const logoRows = await safe("logos", q<Row>(
    `SELECT id, developer_id, storage_key, external_url, width, height FROM media_assets
      WHERE is_public = 1 AND (${logoIds.length ? `id IN (${ph(logoIds)}) OR ` : ""}(developer_id IN (${D}) AND (kind = 'logo' OR asset_type = 'logo')))
      ORDER BY is_primary DESC, id`,
    [...logoIds, ...devIds],
  ), [] as Row[]);

  const out: PromoterRegistry[] = [];
  for (const id of devIds) {
    const d = devs.find((x) => Number(x.id) === id);
    if (!d) continue;
    const fprov = prov.filter((p) => Number(p.entity_id) === id);
    const fieldProvenance: Record<string, Provenance> = {};
    for (const p of fprov) fieldProvenance[p.field_name] ??= provFromField(p);
    const job = jobs.find((j) => Number(j.entity_id) === id);
    const logoRow =
      logoRows.find((l) => num(d.logo_asset_id) != null && Number(l.id) === Number(d.logo_asset_id)) ??
      logoRows.find((l) => Number(l.developer_id) === id) ??
      logoRows.find((l) => num(d.logo_media_id) != null && Number(l.id) === Number(d.logo_media_id));
    const gid = num(d.group_id);
    out.push({
      id,
      slug: String(d.slug),
      name: displayName(String(d.legal_name)),
      legalName: String(d.legal_name),
      role: roles.get(id) ?? "promoter",
      promoterType: str(d.promoter_type),
      cinOrLlpin: str(d.cin_or_llpin),
      incorporationDate: str(d.incorporation_date),
      roc: str(d.roc),
      companyStatus: str(d.company_status),
      registeredAddress: str(d.registered_address),
      website: str(d.website),
      authorisedCapital: num(d.authorised_capital),
      paidUpCapital: num(d.paid_up_capital),
      lastAgmDate: str(d.last_agm_date),
      registryStatus: String(d.registry_status ?? "pending"),
      riskFlags: parseRiskFlags(str(d.risk_flags)),
      openCharges: Number(charges.find((c) => Number(c.developer_id) === id)?.n ?? 0),
      logo: logoRow ? { url: await storageUrl(str(logoRow.storage_key), str(logoRow.external_url)), width: num(logoRow.width), height: num(logoRow.height) } : null,
      directors: directors.filter((x) => Number(x.developer_id) === id).map((x) => ({ name: String(x.name), din: String(x.din), designation: str(x.designation) })),
      group: gid != null && d.group_name
        ? {
            id: gid, name: String(d.group_name), slug: String(d.group_slug), website: str(d.group_website),
            evidence: summariseLinkingEvidence(str(d.linking_evidence_json), { dinName: (din) => dinNames.get(din), devName: (x) => devNames.get(x) }),
            members: members.filter((m) => Number(m.group_id) === gid).map((m) => ({ name: displayName(String(m.legal_name)), slug: String(m.slug) })),
          }
        : null,
      provenance: fprov[0] ? provFromField(fprov[0]) : job ? provFromJob(job) : null,
      fieldProvenance,
    });
  }
  return out;
}

/** Profile for a developer page (one promoter). */
export async function getPromoterProfile(developerId: number): Promise<PromoterRegistry | null> {
  const [p] = await safe("promoter profile", getPromoterRegistry([developerId]), [] as PromoterRegistry[]);
  return p ?? null;
}

/**
 * The enriched profile for a project: pass its RERA IDs, or the projects.id (all its registrations are used).
 */
export async function getProjectProfile(arg: string[] | number): Promise<ProjectProfile> {
  const regs = typeof arg === "number"
    ? await q<Row>("SELECT rera_id, project_id, developer_id FROM rera_registrations WHERE project_id = ? ORDER BY registration_date, rera_id", [arg])
    : arg.length
      ? await q<Row>(`SELECT rera_id, project_id, developer_id FROM rera_registrations WHERE rera_id IN (${ph(arg)}) ORDER BY registration_date, rera_id`, arg)
      : [];
  const ids = regs.map((r) => String(r.rera_id));
  const projectIds = [...new Set(regs.map((r) => num(r.project_id)).filter((x): x is number => x != null))];
  const empty: ProjectProfile = {
    reraIds: ids, projectIds, details: [], buildings: [], unitTypes: [], parking: [], professionals: [], agents: [], documents: [], qpr: [],
    litigation: [], litigationScreening: { screened: false, asOf: null, sources: [] }, market: [], location: [], assets: [], promoters: [], quality: [], provenance: {},
  };
  if (!ids.length) return empty;
  const I = ph(ids);

  const pp = await safe("promoter_projects", q<Row>(`SELECT developer_id, role FROM promoter_projects WHERE rera_id IN (${I}) ORDER BY role = 'promoter' DESC, developer_id`, ids), [] as Row[]);
  const roles = new Map<number, string>();
  for (const r of pp) if (!roles.has(Number(r.developer_id))) roles.set(Number(r.developer_id), String(r.role));
  for (const r of regs) if (num(r.developer_id) != null && !roles.has(Number(r.developer_id))) roles.set(Number(r.developer_id), "promoter");
  const devIds = [...roles.keys()];
  const D = ph(devIds);

  const [details, buildings, units, parking, profs, agents, docs, qpr, lit, litJobs, market, location, assets, prov, jobs, promoters, qualityInputs, stored] = await Promise.all([
    safe("details", q<Row>(
      // SELECT * tolerates columns added by later migrations (e.g. 014 original/revised completion as shown on MahaRERA).
      `SELECT * FROM rera_project_details WHERE rera_id IN (${I})`, ids), [] as Row[]),
    safe("buildings", q<Row>(`SELECT * FROM rera_buildings WHERE rera_id IN (${I}) ORDER BY rera_id, id`, ids), [] as Row[]),
    safe("unit types", q<Row>(`SELECT rera_id, building_name, apartment_type, carpet_area_sqm, carpet_area_sqft, total_units, booked_units, available_units FROM rera_unit_types WHERE rera_id IN (${I}) ORDER BY rera_id, id`, ids), [] as Row[]),
    safe("parking", q<Row>(`SELECT rera_id, building_name, parking_type, two_wheeler, four_wheeler, total, allotted FROM rera_parking WHERE rera_id IN (${I}) ORDER BY rera_id, id`, ids), [] as Row[]),
    safe("professionals", q<Row>(`SELECT rera_id, role, name, registration_no FROM rera_professionals WHERE rera_id IN (${I}) ORDER BY FIELD(role,'architect','engineer','chartered_accountant','contractor','other'), name`, ids), [] as Row[]),
    safe("agents", q<Row>(`SELECT rera_id, agent_name, agent_rera_no FROM rera_agents WHERE rera_id IN (${I}) ORDER BY agent_name`, ids), [] as Row[]),
    // Metadata only: never select text_extracted or stored_path.
    safe("documents", q<Row>(
      `SELECT id, rera_id, doc_category, doc_name, DATE_FORMAT(uploaded_on,'%Y-%m-%d') uploaded_on, source_url, (stored_path IS NOT NULL) has_stored, fetch_status
         FROM rera_documents WHERE rera_id IN (${I}) ORDER BY uploaded_on IS NULL, uploaded_on DESC, id DESC`, ids), [] as Row[]),
    safe("qpr", q<Row>(
      `SELECT q.rera_id, q.quarter, q.construction_pct, q.units_booked, q.funds_utilised, d.doc_name, d.source_url, DATE_FORMAT(d.uploaded_on,'%Y-%m-%d') uploaded_on
         FROM qpr q LEFT JOIN rera_documents d ON d.id = q.source_doc_id WHERE q.rera_id IN (${I}) ORDER BY q.quarter DESC, q.rera_id`, ids), [] as Row[]),
    safe("litigation", q<Row>(
      `SELECT id, rera_id, developer_id, forum, case_no, DATE_FORMAT(filing_date,'%Y-%m-%d') filing_date, status, DATE_FORMAT(next_date,'%Y-%m-%d') next_date,
              match_method, match_confidence, review_status, source_url, DATE_FORMAT(created_at,'%Y-%m-%d') created_at
         FROM litigation
        WHERE (rera_id IN (${I})${devIds.length ? ` OR developer_id IN (${D})` : ""})
          AND review_status <> 'rejected' AND (review_status = 'accepted' OR match_confidence >= 0.70)
        ORDER BY next_date IS NULL, next_date, filing_date DESC`,
      [...ids, ...devIds]), [] as Row[]),
    safe("litigation jobs", q<Row>(
      `SELECT pj.source, sr.name source_name, pj.status, DATE_FORMAT(COALESCE(pj.finished_at, pj.started_at, pj.created_at),'%Y-%m-%d') checked_at
         FROM pipeline_jobs pj LEFT JOIN source_registry sr ON sr.code = pj.source
        WHERE pj.agent = 'E' AND ((pj.entity_type = 'rera' AND pj.entity_id IN (${I}))${devIds.length ? ` OR (pj.entity_type = 'promoter' AND pj.entity_id IN (${D}))` : ""})
        ORDER BY checked_at DESC`,
      [...ids, ...devIds.map(String)]), [] as Row[]),
    safe("market", q<Row>(
      `SELECT rera_id, portal, listing_url, config_label, carpet_sqft_claimed, price_min, price_max, price_per_sqft, possession_claimed, amenities_json,
              source_kind, rera_verified_on_page, DATE_FORMAT(fetched_at,'%Y-%m-%d') fetched_at
         FROM market_listings WHERE rera_id IN (${I}) AND source_kind IN ('licensed_feed','manual') ORDER BY fetched_at DESC`, ids), [] as Row[]),
    safe("location", q<Row>(`SELECT rera_id, poi_type, poi_name, distance_m, source, source_ref, DATE_FORMAT(computed_at,'%Y-%m-%d') computed_at FROM location_context WHERE rera_id IN (${I}) ORDER BY poi_type, distance_m`, ids), [] as Row[]),
    projectIds.length
      ? safe("assets", q<Row>(
          `SELECT m.id, m.kind, m.asset_type, m.storage_key, m.external_url, m.width, m.height, m.attribution, m.rights_holder, m.rights, m.source_name,
                  DATE_FORMAT(m.fetched_at,'%Y-%m-%d') fetched_at, m.is_primary
             FROM project_media pm JOIN media_assets m ON m.id = pm.media_id
            WHERE pm.project_id IN (${ph(projectIds)}) AND m.is_public = 1 ORDER BY m.is_primary DESC, pm.sort, m.id`, projectIds), [] as Row[])
      : Promise.resolve([] as Row[]),
    safe("provenance", q<ProvRow>(
      `SELECT fp.entity_type, fp.entity_id, fp.field_name, COALESCE(fp.source_name, s.name) source_name, fp.source_ref,
              DATE_FORMAT(fp.retrieved_at,'%Y-%m-%d') retrieved_at, fp.confidence, fp.confidence_score, fp.extraction_method
         FROM field_provenance fp LEFT JOIN sources s ON s.id = fp.source_id
        WHERE fp.is_current = 1 AND fp.entity_type <> 'project'
          AND (fp.entity_id IN (${I}) OR ${ids.map(() => "fp.entity_id LIKE ?").join(" OR ")})
        ORDER BY fp.retrieved_at DESC, fp.id DESC`, [...ids, ...ids.map((id) => `${id}:%`)]), [] as ProvRow[]),
    safe("jobs", q<JobRow>(
      `SELECT pj.entity_id, pj.agent, pj.source, sr.name source_name, sr.base_url, pj.status, DATE_FORMAT(pj.finished_at,'%Y-%m-%d') finished_at
         FROM pipeline_jobs pj LEFT JOIN source_registry sr ON sr.code = pj.source
        WHERE pj.entity_type = 'rera' AND pj.entity_id IN (${I}) AND pj.status IN ('done','partial','not_found')
        ORDER BY pj.finished_at DESC`, ids), [] as JobRow[]),
    safe("promoters", getPromoterRegistry(devIds, roles), [] as PromoterRegistry[]),
    safe("quality inputs", loadQualityInputs(q, ids), new Map()),
    safe("stored quality", q<Row>(`SELECT rera_id, DATE_FORMAT(computed_at,'%Y-%m-%d') computed_at FROM project_quality WHERE rera_id IN (${I})`, ids), [] as Row[]),
  ]);

  // Section provenance: newest field_provenance row for the section, else the newest finished job of the section's agent.
  const provenance: Partial<Record<SectionKey, Provenance>> = {};
  const detailFieldProv = new Map<string, Record<string, Provenance>>();
  for (const p of prov) {
    const sec = sectionOfEntityType(p.entity_type);
    provenance[sec] ??= provFromField(p);
    if (sec === "details") {
      // Row-level entity ids look like "<RERA ID>:<row key>"; detail rows use the bare RERA ID.
      const rid = p.entity_id.split(":")[0];
      const m = detailFieldProv.get(rid) ?? {};
      m[p.field_name] ??= provFromField(p);
      detailFieldProv.set(rid, m);
    }
  }
  for (const [sec, agentsFor] of Object.entries(SECTION_AGENT) as Array<[SectionKey, string[]]>) {
    if (provenance[sec] || sec === "promoter") continue;
    const j = jobs.find((x) => agentsFor.includes(x.agent) && x.status !== "not_found");
    if (j) provenance[sec] = provFromJob(j);
  }
  if (promoters[0]?.provenance) provenance.promoter = promoters[0].provenance;

  // Litigation screening: a source counts as screened when a job finished (hit or confirmed empty) or a case exists.
  const srcMap = new Map<string, { code: string; name: string; status: string; checkedAt: string | null }>();
  for (const j of litJobs) {
    const code = String(j.source);
    if (!srcMap.has(code)) srcMap.set(code, { code, name: str(j.source_name) ?? code, status: String(j.status), checkedAt: str(j.checked_at) });
  }
  for (const l of lit) {
    const code = FORUM_SOURCE[String(l.forum)];
    if (code && !srcMap.has(code)) srcMap.set(code, { code, name: code, status: "done", checkedAt: str(l.created_at) });
  }
  const screenedSources = [...srcMap.values()].filter((s) => (SCREENED_STATUSES as readonly string[]).includes(s.status));
  // "As of": the newest finished screening job; case-record dates only when no job is recorded.
  const jobDates = litJobs.filter((j) => (SCREENED_STATUSES as readonly string[]).includes(String(j.status))).map((j) => str(j.checked_at)).filter((x): x is string => !!x);
  const asOf = (jobDates.length ? jobDates : screenedSources.map((s) => s.checkedAt).filter((x): x is string => !!x)).sort().at(-1) ?? null;

  const storedAt = new Map(stored.map((s) => [String(s.rera_id), str(s.computed_at)]));
  const quality: ProfileQuality[] = ids.flatMap((id) => {
    const inp = qualityInputs.get(id);
    if (!inp) return [];
    const r = evaluate(inp);
    return [{ reraId: id, score: r.score, components: r.components, issues: r.issues, storedAt: storedAt.get(id) ?? null }];
  });

  return {
    reraIds: ids,
    projectIds,
    details: details.map((d) => ({
      reraId: String(d.rera_id),
      planningAuthority: str(d.planning_authority),
      landAreaSqm: num(d.land_area_sqm),
      approvedLayoutAreaSqm: num(d.approved_layout_area_sqm),
      permissibleBuiltupSqm: num(d.permissible_builtup_sqm),
      sanctionedBuiltupSqm: num(d.sanctioned_builtup_sqm),
      rgOpenSpaceSqm: num(d.rg_open_space_sqm),
      addressLine: str(d.address_line),
      village: str(d.village),
      ctsSurveyNo: str(d.cts_survey_no),
      boundaries: { east: str(d.boundary_east), west: str(d.boundary_west), north: str(d.boundary_north), south: str(d.boundary_south) },
      latitude: num(d.latitude),
      longitude: num(d.longitude),
      extensionCount: num(d.extension_count),
      litigationDeclared: bool(d.litigation_declared),
      investorOtherThanPromoter: bool(d.investor_other_than_promoter),
      bankName: str(d.bank_name),
      hasFinancialEncumbrance: bool(d.has_financial_encumbrance),
      lastReraUpdate: str(d.last_rera_update)?.slice(0, 10) ?? null,
      originalCompletion: str(d.original_completion)?.slice(0, 10) ?? null,
      revisedCompletion: str(d.revised_completion)?.slice(0, 10) ?? null,
      fieldProvenance: detailFieldProv.get(String(d.rera_id)) ?? {},
      provenance: provenance.details ?? null,
    })),
    buildings: buildings.map((b) => ({
      reraId: String(b.rera_id), buildingName: String(b.building_name), wing: str(b.wing), sanctionedFloors: num(b.sanctioned_floors), habitableFloors: num(b.habitable_floors),
      residentialUnits: num(b.residential_units), nonResidentialUnits: num(b.non_residential_units), totalUnits: num(b.total_units), ccIssuedUpto: str(b.cc_issued_upto), ocStatus: str(b.oc_status),
    })),
    unitTypes: units.map((u) => ({
      reraId: String(u.rera_id), buildingName: str(u.building_name), apartmentType: String(u.apartment_type), carpetAreaSqm: num(u.carpet_area_sqm), carpetAreaSqft: num(u.carpet_area_sqft),
      totalUnits: num(u.total_units), bookedUnits: num(u.booked_units), availableUnits: num(u.available_units),
    })),
    parking: parking.map((p) => ({ reraId: String(p.rera_id), buildingName: str(p.building_name), parkingType: String(p.parking_type), twoWheeler: num(p.two_wheeler), fourWheeler: num(p.four_wheeler), total: num(p.total), allotted: num(p.allotted) })),
    professionals: profs.map((p) => ({ reraId: String(p.rera_id), role: String(p.role), name: String(p.name), registrationNo: str(p.registration_no) })),
    agents: agents.map((a) => ({ reraId: String(a.rera_id), agentName: String(a.agent_name), agentReraNo: str(a.agent_rera_no) })),
    documents: docs.map((d) => ({ id: Number(d.id), reraId: String(d.rera_id), category: String(d.doc_category), name: String(d.doc_name), uploadedOn: str(d.uploaded_on), sourceUrl: str(d.source_url), hasStoredCopy: Number(d.has_stored) === 1, status: String(d.fetch_status) })),
    qpr: qpr.map((x) => ({
      reraId: String(x.rera_id), quarter: String(x.quarter), constructionPct: num(x.construction_pct), unitsBooked: num(x.units_booked), fundsUtilised: num(x.funds_utilised),
      sourceDoc: x.doc_name ? { name: String(x.doc_name), url: str(x.source_url), uploadedOn: str(x.uploaded_on) } : null,
    })),
    litigation: lit.map((l) => ({
      id: Number(l.id), reraId: str(l.rera_id), developerId: num(l.developer_id), forum: String(l.forum), caseNo: String(l.case_no), filingDate: str(l.filing_date), status: str(l.status),
      nextDate: str(l.next_date), matchMethod: String(l.match_method), matchConfidence: Number(l.match_confidence), reviewStatus: String(l.review_status), sourceUrl: str(l.source_url), recordedAt: str(l.created_at),
    })),
    litigationScreening: { screened: screenedSources.length > 0, asOf, sources: [...srcMap.values()] },
    market: market.map((m) => {
      let amenities: string[] = [];
      try {
        const a = m.amenities_json ? JSON.parse(String(m.amenities_json)) : [];
        amenities = Array.isArray(a) ? a.map(String) : [];
      } catch { /* invalid JSON → none */ }
      return {
        reraId: String(m.rera_id), portal: String(m.portal), listingUrl: str(m.listing_url), configLabel: str(m.config_label), carpetSqftClaimed: num(m.carpet_sqft_claimed),
        priceMin: num(m.price_min), priceMax: num(m.price_max), pricePerSqft: num(m.price_per_sqft), possessionClaimed: str(m.possession_claimed), amenities,
        sourceKind: String(m.source_kind), reraVerifiedOnPage: Number(m.rera_verified_on_page) === 1, fetchedAt: String(m.fetched_at),
      };
    }),
    location: location.map((l) => ({ reraId: String(l.rera_id), poiType: String(l.poi_type), poiName: str(l.poi_name), distanceM: Number(l.distance_m), source: String(l.source), sourceRef: str(l.source_ref), computedAt: str(l.computed_at) })),
    assets: await Promise.all(assets.map(async (m) => ({
      id: Number(m.id), kind: String(m.kind), assetType: str(m.asset_type), url: await storageUrl(str(m.storage_key), str(m.external_url)), width: num(m.width), height: num(m.height),
      attribution: str(m.attribution), rightsHolder: str(m.rights_holder), rights: String(m.rights), sourceName: str(m.source_name), fetchedAt: str(m.fetched_at), isPrimary: Number(m.is_primary) === 1,
    }))),
    promoters,
    quality,
    provenance,
  };
}
