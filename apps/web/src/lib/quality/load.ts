/**
 * Loads rule and score inputs for a batch of RERA IDs with a fixed number of set-based queries (no per-row queries),
 * evaluates them, and stores the result in project_quality. The query function is injected so scripts, tests and
 * the read model share one code path.
 */
import { validate, type Issue, type RuleId, type RuleInput } from "./rules";
import { computeScore, LITIGATION_SOURCES, type LitigationSource, type ScoreInput, type ScoreResult } from "./score";
import { isAreaPin } from "../area-pin";

export type QueryFn = <T>(sql: string, params?: unknown[]) => Promise<T[]>;

type Row = Record<string, unknown>;

const num = (v: unknown): number | null => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const str = (v: unknown): string | null => (v == null ? null : String(v));
const bool = (v: unknown): boolean | null => (v == null ? null : Number(v) === 1 || v === true);
const ph = (xs: unknown[]) => xs.map(() => "?").join(",");

/** Litigation forum → the source that was screened to find it. */
export const FORUM_SOURCE: Record<string, LitigationSource> = {
  maharera_complaint: "maharera_complaints",
  maharera_appeal: "maharera_complaints",
  ecourts_district: "ecourts",
  high_court: "bombay_hc",
  nclt: "nclt_ibbi",
  ibbi: "nclt_ibbi",
  consumer_commission: "consumer_commission",
};

/** Job statuses that mean "the source was checked" (a hit or a confirmed empty result). */
export const SCREENED_STATUSES = ["done", "partial", "not_found"] as const;

export type QualityInputs = { reraId: string; projectId: number | null; developerIds: number[]; rule: RuleInput; score: ScoreInput };

export async function loadQualityInputs(q: QueryFn, reraIds: string[]): Promise<Map<string, QualityInputs>> {
  const out = new Map<string, QualityInputs>();
  if (!reraIds.length) return out;
  const P = ph(reraIds);

  const regs = await q<Row>(
    `SELECT r.rera_id, r.project_id, r.developer_id, r.registered_name, r.promoter_name_raw, r.project_type, r.status,
            COALESCE(di.name, r.raw_district) district, COALESCE(t.name, r.raw_taluka) taluka, r.pincode,
            DATE_FORMAT(r.registration_date,'%Y-%m-%d') registration_date, DATE_FORMAT(r.original_completion,'%Y-%m-%d') original_completion,
            DATE_FORMAT(r.proposed_completion,'%Y-%m-%d') proposed_completion, r.total_units, p.lat p_lat, p.lng p_lng, p.location_status, p.location_accuracy_m p_acc
       FROM rera_registrations r
       LEFT JOIN geo_areas di ON di.id = r.district_id LEFT JOIN geo_areas t ON t.id = r.taluka_id
       LEFT JOIN projects p ON p.id = r.project_id
      WHERE r.rera_id IN (${P})`,
    reraIds,
  );
  if (!regs.length) return out;
  const ids = regs.map((r) => String(r.rera_id));
  const I = ph(ids);
  const projectIds = [...new Set(regs.map((r) => num(r.project_id)).filter((x): x is number => x != null))];

  const [details, buildings, units, docs, pp, market, poi] = await Promise.all([
    q<Row>(
      // SELECT * tolerates columns added later (014: original_completion / revised_completion as shown on MahaRERA).
      `SELECT * FROM rera_project_details WHERE rera_id IN (${I})`,
      ids,
    ),
    q<Row>(`SELECT rera_id, building_name, total_units, residential_units, non_residential_units, oc_status FROM rera_buildings WHERE rera_id IN (${I}) ORDER BY id`, ids),
    q<Row>(`SELECT rera_id, building_name, apartment_type, carpet_area_sqm, total_units, booked_units FROM rera_unit_types WHERE rera_id IN (${I}) ORDER BY id`, ids),
    q<Row>(`SELECT DISTINCT rera_id, doc_category FROM rera_documents WHERE rera_id IN (${I})`, ids),
    q<Row>(`SELECT rera_id, developer_id, role FROM promoter_projects WHERE rera_id IN (${I})`, ids),
    q<Row>(`SELECT rera_id, COUNT(*) n FROM market_listings WHERE rera_id IN (${I}) AND source_kind IN ('licensed_feed','manual') GROUP BY rera_id`, ids),
    q<Row>(
      `SELECT rera_id, COUNT(*) n, SUM(poi_type IN ('rail_station','metro_station')) transit FROM location_context WHERE rera_id IN (${I}) GROUP BY rera_id`,
      ids,
    ),
  ]);

  // Promoters: explicit promoter_projects links first, the registry's developer_id as fallback.
  const devByRera = new Map<string, number[]>();
  for (const r of pp) {
    const k = String(r.rera_id);
    const list = devByRera.get(k) ?? [];
    const id = Number(r.developer_id);
    if (r.role === "promoter") list.unshift(id); else list.push(id);
    devByRera.set(k, list);
  }
  for (const r of regs) {
    const k = String(r.rera_id);
    const d = num(r.developer_id);
    if (d == null) continue;
    const list = devByRera.get(k) ?? [];
    if (!list.includes(d)) list.push(d);
    devByRera.set(k, list);
  }
  const devIds = [...new Set([...devByRera.values()].flat())];
  const D = ph(devIds);

  const [devs, directorCounts, jobs, lit, images, devLogos] = await Promise.all([
    devIds.length
      ? q<Row>(
          `SELECT d.id, d.promoter_type, d.registry_status, d.cin_or_llpin, DATE_FORMAT(d.incorporation_date,'%Y-%m-%d') incorporation_date,
                  d.company_status, d.registered_address, d.logo_asset_id, g.logo_media_id
             FROM developers d LEFT JOIN developer_groups g ON g.id = d.group_id WHERE d.id IN (${D})`,
          devIds,
        )
      : Promise.resolve([] as Row[]),
    devIds.length
      ? q<Row>(`SELECT developer_id, COUNT(*) n FROM promoter_directors WHERE developer_id IN (${D}) AND ceased_on IS NULL GROUP BY developer_id`, devIds)
      : Promise.resolve([] as Row[]),
    q<Row>(
      `SELECT entity_type, entity_id, source FROM pipeline_jobs
        WHERE agent = 'E' AND status IN (${ph([...SCREENED_STATUSES])})
          AND ((entity_type = 'rera' AND entity_id IN (${I}))${devIds.length ? ` OR (entity_type = 'promoter' AND entity_id IN (${D}))` : ""})`,
      [...SCREENED_STATUSES, ...ids, ...devIds.map(String)],
    ),
    q<Row>(
      `SELECT DISTINCT rera_id, developer_id, forum FROM litigation WHERE rera_id IN (${I})${devIds.length ? ` OR developer_id IN (${D})` : ""}`,
      [...ids, ...devIds],
    ),
    projectIds.length
      ? q<Row>(
          `SELECT pm.project_id, COUNT(*) n, MAX(m.is_primary = 1 AND (m.asset_type = 'elevation' OR m.asset_type IS NULL)) has_primary
             FROM project_media pm JOIN media_assets m ON m.id = pm.media_id
            WHERE pm.project_id IN (${ph(projectIds)}) AND m.kind IN ('image','floor_plan')
              AND (m.asset_type IS NULL OR m.asset_type <> 'logo')
              AND (m.is_public = 1 OR m.rights IN ('official_regulatory','official_builder'))
            GROUP BY pm.project_id`,
          projectIds,
        )
      : Promise.resolve([] as Row[]),
    devIds.length
      ? q<Row>(
          `SELECT DISTINCT developer_id FROM media_assets
            WHERE developer_id IN (${D}) AND (kind = 'logo' OR asset_type = 'logo')
              AND (is_public = 1 OR rights IN ('official_regulatory','official_builder'))`,
          devIds,
        )
      : Promise.resolve([] as Row[]),
  ]);

  // Logos referenced by developers.logo_asset_id / developer_groups.logo_media_id must exist with usable rights.
  const refIds = [...new Set(devs.flatMap((d) => [num(d.logo_asset_id), num(d.logo_media_id)]).filter((x): x is number => x != null))];
  const usableRefs = refIds.length
    ? new Set(
        (await q<Row>(`SELECT id FROM media_assets WHERE id IN (${ph(refIds)}) AND (is_public = 1 OR rights IN ('official_regulatory','official_builder'))`, refIds)).map((r) => Number(r.id)),
      )
    : new Set<number>();

  const group = <K extends string>(rows: Row[], key: K) => {
    const m = new Map<string, Row[]>();
    for (const r of rows) {
      const k = String(r[key]);
      m.set(k, [...(m.get(k) ?? []), r]);
    }
    return m;
  };
  const detailBy = new Map(details.map((d) => [String(d.rera_id), d]));
  const bBy = group(buildings, "rera_id");
  const uBy = group(units, "rera_id");
  const docBy = group(docs, "rera_id");
  const devBy = new Map(devs.map((d) => [Number(d.id), d]));
  const dirBy = new Map(directorCounts.map((d) => [Number(d.developer_id), Number(d.n)]));
  const marketBy = new Map(market.map((m) => [String(m.rera_id), Number(m.n)]));
  const poiBy = new Map(poi.map((m) => [String(m.rera_id), { n: Number(m.n), transit: Number(m.transit) > 0 }]));
  const imgBy = new Map(images.map((m) => [Number(m.project_id), { n: Number(m.n), primary: Number(m.has_primary) === 1 }]));
  const logoDevs = new Set(devLogos.map((r) => Number(r.developer_id)));

  for (const r of regs) {
    const reraId = String(r.rera_id);
    const d = detailBy.get(reraId) ?? null;
    const dIds = devByRera.get(reraId) ?? [];
    const primary = dIds.length ? devBy.get(dIds[0]) ?? null : null;
    const screened = new Set<LitigationSource>();
    for (const j of jobs) {
      const hit = (j.entity_type === "rera" && j.entity_id === reraId) || (j.entity_type === "promoter" && dIds.includes(Number(j.entity_id)));
      if (hit && (LITIGATION_SOURCES as readonly string[]).includes(String(j.source))) screened.add(j.source as LitigationSource);
    }
    for (const l of lit) {
      const hit = l.rera_id === reraId || (l.developer_id != null && dIds.includes(Number(l.developer_id)));
      const src = FORUM_SOURCE[String(l.forum)];
      if (hit && src) screened.add(src);
    }
    const projectId = num(r.project_id);
    const img = projectId != null ? imgBy.get(projectId) : undefined;
    const logo = dIds.some((id) => {
      const dv = devBy.get(id);
      return logoDevs.has(id) || (!!dv && ((num(dv.logo_asset_id) != null && usableRefs.has(Number(dv.logo_asset_id))) || (num(dv.logo_media_id) != null && usableRefs.has(Number(dv.logo_media_id)))));
    });

    const bRows = bBy.get(reraId) ?? [];
    const uRows = uBy.get(reraId) ?? [];
    const coordinates: RuleInput["coordinates"] = [];
    if (d && num(d.latitude) != null && num(d.longitude) != null) coordinates.push({ lat: num(d.latitude)!, lng: num(d.longitude)!, field: "rera_project_details.latitude/longitude" });
    if (num(r.p_lat) != null && num(r.p_lng) != null && r.location_status !== "pending" && !isAreaPin(num(r.p_acc))) coordinates.push({ lat: num(r.p_lat)!, lng: num(r.p_lng)!, field: "projects.lat/lng" });

    const rule: RuleInput = {
      reraId,
      status: str(r.status),
      projectType: str(r.project_type),
      projectTotalUnits: num(r.total_units),
      // MahaRERA page dates win over the AskRera snapshot when captured.
      originalCompletion: str(d?.original_completion)?.slice(0, 10) ?? str(r.original_completion),
      revisedCompletion: str(d?.revised_completion)?.slice(0, 10) ?? str(r.proposed_completion),
      buildings: bRows.map((b) => ({ name: String(b.building_name), totalUnits: num(b.total_units), residentialUnits: num(b.residential_units), nonResidentialUnits: num(b.non_residential_units), ocStatus: str(b.oc_status) })),
      unitTypes: uRows.map((u) => ({ buildingName: str(u.building_name), apartmentType: String(u.apartment_type), carpetAreaSqm: num(u.carpet_area_sqm), totalUnits: num(u.total_units), bookedUnits: num(u.booked_units) })),
      coordinates,
      documentCategories: (docBy.get(reraId) ?? []).map((x) => String(x.doc_category)),
    };
    const score: ScoreInput = {
      registry: {
        registeredName: str(r.registered_name), promoterName: str(r.promoter_name_raw), projectType: str(r.project_type), status: str(r.status),
        district: str(r.district), taluka: str(r.taluka), pincode: str(r.pincode), registrationDate: str(r.registration_date),
        originalCompletion: str(r.original_completion), proposedCompletion: str(r.proposed_completion), totalUnits: num(r.total_units),
      },
      details: d
        ? {
            planningAuthority: str(d.planning_authority), landAreaSqm: num(d.land_area_sqm), sanctionedBuiltupSqm: num(d.sanctioned_builtup_sqm),
            addressLine: str(d.address_line), village: str(d.village), ctsSurveyNo: str(d.cts_survey_no),
            boundaries: { east: str(d.boundary_east), west: str(d.boundary_west), north: str(d.boundary_north), south: str(d.boundary_south) },
            latitude: num(d.latitude), longitude: num(d.longitude), extensionCount: num(d.extension_count),
            litigationDeclared: bool(d.litigation_declared), hasFinancialEncumbrance: bool(d.has_financial_encumbrance), lastReraUpdate: str(d.last_rera_update)?.slice(0, 10) ?? null,
          }
        : null,
      buildingCount: bRows.length,
      unitTypes: rule.unitTypes.map((u) => ({ carpetAreaSqm: u.carpetAreaSqm, totalUnits: u.totalUnits, bookedUnits: u.bookedUnits })),
      promoter: dIds.length
        ? {
            linked: true,
            promoterType: str(primary?.promoter_type), registryStatus: str(primary?.registry_status), cinOrLlpin: str(primary?.cin_or_llpin),
            incorporationDate: str(primary?.incorporation_date), companyStatus: str(primary?.company_status), registeredAddress: str(primary?.registered_address),
            directorCount: dirBy.get(dIds[0]) ?? 0,
          }
        : null,
      litigationScreened: [...screened],
      media: { images: img?.n ?? 0, primaryElevation: img?.primary ?? false, logo },
      market: { listings: marketBy.get(reraId) ?? 0 },
      location: { poiCount: poiBy.get(reraId)?.n ?? 0, hasTransit: poiBy.get(reraId)?.transit ?? false },
    };
    out.set(reraId, { reraId, projectId, developerIds: dIds, rule, score });
  }
  return out;
}

export type QualityResult = ScoreResult & { reraId: string; issues: Issue[]; evaluated: RuleId[] };

export function evaluate(inputs: QualityInputs): QualityResult {
  const s = computeScore(inputs.score);
  const v = validate(inputs.rule);
  return { reraId: inputs.reraId, ...s, issues: v.issues, evaluated: v.evaluated };
}

export async function evaluateBatch(q: QueryFn, reraIds: string[]): Promise<QualityResult[]> {
  const inputs = await loadQualityInputs(q, reraIds);
  return [...inputs.values()].map(evaluate);
}

/**
 * Compact JSON stored in project_quality.components_json: per component {key, label, weight, earned, missing[]}.
 * Per-item points are recomputed live by the read model; storing them for 22k projects would bloat the table.
 */
export function componentsJson(r: QualityResult): string {
  return JSON.stringify(r.components.map((c) => ({ key: c.key, label: c.label, weight: c.weight, earned: c.earned, missing: c.missing })));
}

export function issuesJson(r: QualityResult): string {
  return JSON.stringify({ issues: r.issues, evaluated: r.evaluated });
}

/** Upserts results into project_quality, 100 rows per statement (stays well under max_allowed_packet). */
export async function saveQuality(q: QueryFn, results: QualityResult[]): Promise<void> {
  for (let i = 0; i < results.length; i += 100) {
    const part = results.slice(i, i + 100);
    const values = part.map(() => "(?, ?, ?, ?, UTC_TIMESTAMP())").join(",");
    await q(
      `INSERT INTO project_quality (rera_id, completeness_score, components_json, issues_json, computed_at) VALUES ${values}
       ON DUPLICATE KEY UPDATE completeness_score = VALUES(completeness_score), components_json = VALUES(components_json),
         issues_json = VALUES(issues_json), computed_at = VALUES(computed_at)`,
      part.flatMap((r) => [r.reraId, r.score, componentsJson(r), issuesJson(r)]),
    );
  }
}
