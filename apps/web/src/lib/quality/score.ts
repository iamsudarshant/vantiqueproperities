/**
 * Per-project completeness score (0–100), spec Phase 6 step 3. Pure: no I/O.
 *
 *   core RERA 40 · unit types 15 · promoter + MCA 15 · litigation 10 · images + logo 10 · market + location 10
 *
 * What counts inside each component is defined below (CORE_FIELDS, scoreUnitTypes, …) and in docs/QUALITY.md.
 * The score measures how much of the target profile we hold, not whether the project is good.
 */

export const WEIGHTS = { core: 40, unitTypes: 15, promoter: 15, litigation: 10, media: 10, marketLocation: 10 } as const;
export type ComponentKey = keyof typeof WEIGHTS;

export const COMPONENT_LABEL: Record<ComponentKey, string> = {
  core: "Core RERA registration",
  unitTypes: "Unit types",
  promoter: "Promoter and company registry",
  litigation: "Litigation screening",
  media: "Images and logo",
  marketLocation: "Market and location",
};

export type ScoreItem = { key: string; label: string; points: number; earned: number };
export type Component = { key: ComponentKey; label: string; weight: number; earned: number; items: ScoreItem[]; missing: string[] };
export type ScoreResult = { score: number; components: Component[] };

/** Litigation sources (source_registry codes) a project is screened against. */
export const LITIGATION_SOURCES = ["maharera_complaints", "ecourts", "bombay_hc", "nclt_ibbi", "consumer_commission"] as const;
export type LitigationSource = (typeof LITIGATION_SOURCES)[number];

export type ScoreInput = {
  /** AskRera registry fields (rera_registrations). */
  registry: {
    registeredName: string | null;
    promoterName: string | null;
    projectType: string | null;
    status: string | null;
    district: string | null;
    taluka: string | null;
    pincode: string | null;
    registrationDate: string | null;
    originalCompletion: string | null;
    proposedCompletion: string | null;
    totalUnits: number | null;
  };
  /** rera_project_details row (null when not captured). */
  details: {
    planningAuthority: string | null;
    landAreaSqm: number | null;
    sanctionedBuiltupSqm: number | null;
    addressLine: string | null;
    village: string | null;
    ctsSurveyNo: string | null;
    boundaries: { east: string | null; west: string | null; north: string | null; south: string | null };
    latitude: number | null;
    longitude: number | null;
    extensionCount: number | null;
    litigationDeclared: boolean | null;
    hasFinancialEncumbrance: boolean | null;
    lastReraUpdate: string | null;
  } | null;
  buildingCount: number;
  unitTypes: Array<{ carpetAreaSqm: number | null; totalUnits: number | null; bookedUnits: number | null }>;
  promoter: {
    linked: boolean;
    promoterType: string | null;
    registryStatus: string | null;
    cinOrLlpin: string | null;
    incorporationDate: string | null;
    companyStatus: string | null;
    registeredAddress: string | null;
    directorCount: number;
  } | null;
  /** Litigation sources checked for this project or its promoter (done / partial / not_found, or a hit exists). */
  litigationScreened: LitigationSource[];
  media: { images: number; primaryElevation: boolean; logo: boolean };
  market: { listings: number };
  location: { poiCount: number; hasTransit: boolean };
};

const filled = (v: unknown) => v != null && !(typeof v === "string" && v.trim() === "");
const r1 = (x: number) => Math.round(x * 100) / 100;

/** Core RERA: 11 registry fields (AskRera) + 13 regulatory-detail fields; each field has equal weight. */
export function coreFields(i: ScoreInput): Array<{ key: string; label: string; ok: boolean }> {
  const r = i.registry;
  const d = i.details;
  const b = d?.boundaries;
  return [
    { key: "registered_name", label: "Registered name", ok: filled(r.registeredName) },
    { key: "promoter_name", label: "Promoter name", ok: filled(r.promoterName) },
    { key: "project_type", label: "Project type", ok: filled(r.projectType) },
    { key: "status", label: "Registry status", ok: filled(r.status) && r.status !== "unknown" },
    { key: "district", label: "District", ok: filled(r.district) },
    { key: "taluka", label: "Taluka", ok: filled(r.taluka) },
    { key: "pincode", label: "Pincode", ok: filled(r.pincode) },
    { key: "registration_date", label: "Registration date", ok: filled(r.registrationDate) },
    { key: "original_completion", label: "Original completion date", ok: filled(r.originalCompletion) },
    { key: "proposed_completion", label: "Revised completion date", ok: filled(r.proposedCompletion) },
    { key: "total_units", label: "Total units", ok: filled(r.totalUnits) },
    { key: "planning_authority", label: "Planning authority", ok: filled(d?.planningAuthority) },
    { key: "land_area_sqm", label: "Land area", ok: filled(d?.landAreaSqm) },
    { key: "sanctioned_builtup_sqm", label: "Sanctioned built-up area", ok: filled(d?.sanctionedBuiltupSqm) },
    { key: "address_line", label: "Site address", ok: filled(d?.addressLine) },
    { key: "village", label: "Village", ok: filled(d?.village) },
    { key: "cts_survey_no", label: "CTS / survey number", ok: filled(d?.ctsSurveyNo) },
    { key: "boundaries", label: "Boundaries (all four sides)", ok: !!b && filled(b.east) && filled(b.west) && filled(b.north) && filled(b.south) },
    { key: "coordinates", label: "Latitude / longitude as filed", ok: filled(d?.latitude) && filled(d?.longitude) },
    { key: "extension_count", label: "Extension count", ok: filled(d?.extensionCount) },
    { key: "litigation_declared", label: "Litigation declaration", ok: d?.litigationDeclared != null },
    { key: "financial_encumbrance", label: "Financial encumbrance declaration", ok: d?.hasFinancialEncumbrance != null },
    { key: "last_rera_update", label: "Last MahaRERA update date", ok: filled(d?.lastReraUpdate) },
    { key: "buildings", label: "Building details", ok: i.buildingCount > 0 },
  ];
}

function component(key: ComponentKey, items: ScoreItem[]): Component {
  const earned = Math.min(WEIGHTS[key], r1(items.reduce((a, x) => a + x.earned, 0)));
  return { key, label: COMPONENT_LABEL[key], weight: WEIGHTS[key], earned, items, missing: items.filter((x) => x.earned < x.points).map((x) => x.label) };
}

export function scoreCore(i: ScoreInput): Component {
  const f = coreFields(i);
  const each = WEIGHTS.core / f.length;
  return component("core", f.map((x) => ({ key: x.key, label: x.label, points: each, earned: x.ok ? each : 0 })));
}

/** Unit types: rows present 6; carpet area 3, total units 3, booked units 3 (each by share of rows filled). */
export function scoreUnitTypes(i: ScoreInput): Component {
  const rows = i.unitTypes;
  const share = (pick: (u: ScoreInput["unitTypes"][number]) => unknown) => (rows.length ? rows.filter((u) => filled(pick(u))).length / rows.length : 0);
  return component("unitTypes", [
    { key: "rows", label: "Unit-type rows (apartment summary)", points: 6, earned: rows.length ? 6 : 0 },
    { key: "carpet", label: "Carpet area per unit type", points: 3, earned: r1(3 * share((u) => u.carpetAreaSqm)) },
    { key: "total", label: "Total units per unit type", points: 3, earned: r1(3 * share((u) => u.totalUnits)) },
    { key: "booked", label: "Booked units per unit type", points: 3, earned: r1(3 * share((u) => u.bookedUnits)) },
  ]);
}

const MCA_NOT_APPLICABLE = new Set(["individual", "partnership", "proprietorship", "trust", "society", "government"]);

/**
 * Promoter + MCA: linked promoter 3, promoter type 2, then MCA 10 (CIN/LLPIN 3, company status 2, incorporation date 1,
 * registered address 1, directors 3). When the registry is not applicable (individual, firm, trust …, or
 * registry_status = not_applicable) the MCA 10 points are awarded in full.
 */
export function scorePromoter(i: ScoreInput): Component {
  const p = i.promoter;
  const na = !!p && (p.registryStatus === "not_applicable" || (p.promoterType != null && MCA_NOT_APPLICABLE.has(p.promoterType)));
  const items: ScoreItem[] = [
    { key: "linked", label: "Promoter linked to the project", points: 3, earned: p?.linked ? 3 : 0 },
    { key: "promoter_type", label: "Promoter type", points: 2, earned: filled(p?.promoterType) ? 2 : 0 },
  ];
  if (na) {
    items.push({ key: "mca_na", label: "Company registry (not applicable to this promoter type)", points: 10, earned: 10 });
  } else {
    items.push(
      { key: "cin", label: "CIN / LLPIN", points: 3, earned: filled(p?.cinOrLlpin) ? 3 : 0 },
      { key: "company_status", label: "Company status", points: 2, earned: filled(p?.companyStatus) ? 2 : 0 },
      { key: "incorporation_date", label: "Incorporation date", points: 1, earned: filled(p?.incorporationDate) ? 1 : 0 },
      { key: "registered_address", label: "Registered address", points: 1, earned: filled(p?.registeredAddress) ? 1 : 0 },
      { key: "directors", label: "Directors (name, DIN, designation)", points: 3, earned: (p?.directorCount ?? 0) > 0 ? 3 : 0 },
    );
  }
  return component("promoter", items);
}

/** Litigation: MahaRERA complaints screened 4; each of the 4 court sources screened 1.5. Zero hits still counts. */
export function scoreLitigation(i: ScoreInput): Component {
  const s = new Set(i.litigationScreened);
  const label: Record<LitigationSource, string> = {
    maharera_complaints: "MahaRERA complaints and orders screened",
    ecourts: "District courts (eCourts) screened",
    bombay_hc: "Bombay High Court screened",
    nclt_ibbi: "NCLT / IBBI screened",
    consumer_commission: "Consumer commissions screened",
  };
  return component(
    "litigation",
    LITIGATION_SOURCES.map((src) => {
      const pts = src === "maharera_complaints" ? 4 : 1.5;
      return { key: src, label: label[src], points: pts, earned: s.has(src) ? pts : 0 };
    }),
  );
}

/** Images + logo: ≥1 usable project image 4, a primary elevation 2, promoter/group logo 4. */
export function scoreMedia(i: ScoreInput): Component {
  return component("media", [
    { key: "images", label: "Project images or plans (official or licensed)", points: 4, earned: i.media.images > 0 ? 4 : 0 },
    { key: "primary", label: "Primary elevation image", points: 2, earned: i.media.primaryElevation ? 2 : 0 },
    { key: "logo", label: "Developer logo", points: 4, earned: i.media.logo ? 4 : 0 },
  ]);
}

/** Market + location: licensed/manual market listing 5; nearby places recorded 3; a rail or metro station among them 2. */
export function scoreMarketLocation(i: ScoreInput): Component {
  return component("marketLocation", [
    { key: "market", label: "Market listing (licensed feed or manual)", points: 5, earned: i.market.listings > 0 ? 5 : 0 },
    { key: "poi", label: "Nearby places within 2 km", points: 3, earned: i.location.poiCount > 0 ? 3 : 0 },
    { key: "transit", label: "Nearest rail or metro station", points: 2, earned: i.location.hasTransit ? 2 : 0 },
  ]);
}

export function computeScore(i: ScoreInput): ScoreResult {
  const components = [scoreCore(i), scoreUnitTypes(i), scorePromoter(i), scoreLitigation(i), scoreMedia(i), scoreMarketLocation(i)];
  const total = components.reduce((a, c) => a + c.earned, 0);
  return { score: Math.max(0, Math.min(100, Math.round(total))), components };
}
