/**
 * Maps one project file of the owner-supplied MahaRERA export (details/<rera_id>.json.gz) to our columns. Pure: no I/O.
 *
 * The mapping was checked on 2026-12-30 against 72 registrations the team had captured by hand from the same pages.
 *
 * Personal data is deliberately NOT mapped: PAN, Aadhaar, phone, e-mail, home addresses, photographs, bank account
 * numbers, and the names of partners, signatories, individual landowners and complainants stay in the source file.
 */

export type Json = Record<string, unknown>;
export type SectionTable =
  | "rera_buildings" | "rera_parking" | "rera_professionals" | "rera_agents" | "rera_encumbrances" | "rera_non_compliance";
export type SectionRow = Record<string, string | number | null>;
export type CaseRow = { forum: string; case_no: string; case_type: string | null; filing_date: string | null; status: string | null; summary: string | null };
export type MappedDetail = {
  reraId: string;
  sourceUrl: string | null;
  /** When the page was read, UTC 'YYYY-MM-DD HH:MM:SS'. */
  fetchedAt: string | null;
  details: Record<string, string | number | null>;
  sections: Record<SectionTable, SectionRow[]>;
  cases: CaseRow[];
  address: string | null;
  geo: Geotag | null;
};
export type Geotag = { lat: number; lng: number; swapped: boolean; decimals: number };

export const MAX_SECTION_ROWS = 500;
/** The MMR map area; its west edge is the coast (no project lies west of 72.5). */
const MMR = { lat: [18.0, 20.5], lng: [72.5, 74.0] } as const;

/* ---------------------------------------------------------------- values */
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);

/** Trimmed text, or null for blanks and the "NA" / "-" / "0" placeholders promoters type into required boxes. */
export function text(v: unknown, max: number): string | null {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return s && !/^(?:null|n\.?\s?a\.?|n\/a|nil|none|-+|\.+|0+)$/i.test(s) ? s.slice(0, max).trim() : null;
}
/** The portal encrypts some values (base64 blocks of 16 bytes); such a value is never text. */
export const isCipher = (v: unknown) => {
  const s = String(v ?? "").trim();
  return s.length >= 24 && s.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(s) && Buffer.from(s, "base64").length % 16 === 0;
};
const plain = (v: unknown, max: number) => (isCipher(v) ? null : text(v, max));
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = Number(String(v).replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : null;
};
const area = (v: unknown): number | null => {
  const n = num(v);
  return n != null && n > 0 && n < 1e9 ? Math.round(n * 100) / 100 : null;
};
const int = (v: unknown, max: number): number | null => {
  const n = num(v);
  return n != null && Number.isInteger(n) && n >= 0 && n <= max ? n : null;
};
const isoDate = (v: unknown): string | null => {
  const s = String(v ?? "").trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s) ?? null;
  const d = m ? `${m[1]}-${m[2]}-${m[3]}` : /^(\d{2})\/(\d{2})\/(\d{4})$/.test(s) ? s.split("/").reverse().join("-") : null;
  if (!d || d < "1950-01-01" || d > "2090-12-31") return null;
  const t = new Date(`${d}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d ? d : null;
};
const decimals = (v: unknown) => String(v).split(".")[1]?.replace(/0+$/, "").length ?? 0;

/** The promoter's geotag. (0, 0) = never filled in. Latitude and longitude typed into each other's box are put right. */
export function parseGeotag(latRaw: unknown, lngRaw: unknown): Geotag | null {
  let lat = num(latRaw), lng = num(lngRaw);
  if (lat == null || lng == null) return null;
  const swapped = lat >= MMR.lng[0] && lat <= MMR.lng[1] && lng >= MMR.lat[0] && lng <= MMR.lat[1];
  if (swapped) [lat, lng] = [lng, lat];
  if (lat < MMR.lat[0] || lat > MMR.lat[1] || lng < MMR.lng[0] || lng > MMR.lng[1]) return null;
  return { lat, lng, swapped, decimals: Math.min(decimals(latRaw), decimals(lngRaw)) };
}

/** IST page time ("2026-12-26T21:29:47", no zone) → UTC SQL. */
export function istToUtcSql(v: unknown): string | null {
  const s = String(v ?? "");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(s)) return null;
  const d = new Date(`${s.slice(0, 19)}+05:30`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 19).replace("T", " ");
}

const ROLE: Record<string, string> = { Architect: "architect", Engineer: "engineer", "Chartered Accountant": "chartered_accountant", Contractor: "contractor" };

function dedupe<T extends SectionRow>(rows: T[], key: (r: T) => string): T[] {
  const seen = new Set<string>();
  return rows.filter((r) => {
    const k = key(r).toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function forumOf(court: string): string {
  if (/high\s*court/i.test(court)) return "high_court";
  if (/\bnclt\b|company law/i.test(court)) return "nclt";
  if (/consumer/i.test(court)) return "consumer_commission";
  return "ecourts_district";
}

/** Site address in one line, without repeating a part the promoter typed twice. */
export function composeAddress(parts: (string | null)[], pincode: string | null): string | null {
  const out: string[] = [];
  for (const p of parts) {
    if (!p) continue;
    const clean = p.replace(/^[\s,]+|[\s,]+$/g, "");
    if (clean && !out.some((x) => x.toLowerCase().includes(clean.toLowerCase()))) out.push(clean);
  }
  if (out.length < 2) return null;
  return `${out.join(", ")}${pincode && !out.join(" ").includes(pincode) ? ` ${pincode}` : ""}`.slice(0, 600);
}

/* ---------------------------------------------------------------- file */
export function mapDetail(j: Json): MappedDetail | null {
  const reraId = String(j.rera_id ?? "").trim().toUpperCase();
  if (!/^P[A-Z0-9]{9,19}$/.test(reraId)) return null;
  const g = obj(j.generalDetails);
  const land = obj(j.landHeaderDetails);
  const addr = obj(j.landAddressDetails);
  const enc = j.encumbranceDeclaration ? obj(j.encumbranceDeclaration) : null;
  const lit = obj(j.litigation);
  const promoter = obj(j.promoterGeneralDetails);
  const owner = obj(obj(j.landOwnerDetails).landOwnerType);
  const banks = list(j.promoterBankDetails);
  const bank = banks.find((b) => b.personType === "P") ?? banks[0] ?? {};

  const pin = String(addr.pinCode ?? "").trim();
  const pincode = /^[1-9]\d{5}$/.test(pin) ? pin : null;
  const street = plain(addr.street, 300), locality = plain(addr.locality, 160), village = plain(addr.villageName, 160);
  const taluka = plain(addr.talukaName, 160), district = plain(addr.districtName, 160);
  const geo = parseGeotag(obj(j.geoTagging).latitude, obj(j.geoTagging).longitude);
  const original = isoDate(g.originalProjectProposeCompletionDate);
  const revised = isoDate(g.revisedDate) ?? isoDate(g.projectProposeComplitionDate);
  const cases = list(lit.projectLitigationDtlsResponse).filter((c) => Number(c.ifAnyLitigation) === 1);
  const encRows = list(enc?.projectFinancialEncumberance);
  const ifsc = String(bank.ifsccode ?? "").trim().toUpperCase();
  const company = !/individual/i.test(String(promoter.userProfileTypeName ?? ""));
  const gstin = String(promoter.gstinNumber ?? "").trim().toUpperCase();
  const ownerTypes = [Number(owner.isPromoter) === 1 && "Promoter", Number(owner.isPromoterLandowner) === 1 && "Promoter Landowner(s)", Number(owner.isOtherLandowner) === 1 && "Other Landowner(s)"]
    .filter(Boolean).join(", ");

  const details: MappedDetail["details"] = {
    project_status_text: text(obj(obj(j.projectCurrentStatus).coreStatus).statusName, 60),
    promoter_type_text: text(promoter.userProfileTypeName, 80),
    promoter_gstin: company && /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]$/.test(gstin) ? gstin : null,
    planning_authority: text(land.ulbTypeName, 200),
    planning_authority_full_name: text(land.ulbOtherTypeName, 300),
    land_area_sqm: area(land.proposedLandAreaSqmts),
    approved_layout_area_sqm: area(land.landAreaSqmts),
    permissible_builtup_sqm: area(land.totalPermissiblePlotFsi),
    sanctioned_builtup_sqm: area(land.projectProposedNotSanctionedBuildUpArea),
    rg_open_space_sqm: area(land.aggregateArea),
    landowner_types: ownerTypes || null,
    address_line: plain(addr.addressLine, 600),
    street, locality, village, taluka, district, pincode,
    cts_survey_no: plain(land.finalPlotBearingNumber, 200),
    boundary_east: plain(addr.boundariesEast, 300),
    boundary_west: plain(addr.boundariesWest, 300),
    boundary_north: plain(addr.boundariesNorth, 300),
    boundary_south: plain(addr.boundariesSouth, 300),
    latitude: geo ? Math.round(geo.lat * 1e7) / 1e7 : null,
    longitude: geo ? Math.round(geo.lng * 1e7) / 1e7 : null,
    bank_name: text(bank.bankFullName, 200),
    bank_ifsc: /^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc) ? ifsc : null,
    original_completion: original,
    revised_completion: revised && original && revised > original ? revised : null,
    extension_count: Array.isArray(j.previousExtensions) ? j.previousExtensions.length : null,
    // Unanswered declarations stay unknown; they are not a "no".
    litigation_declared: cases.length || Number(lit.isLitigationPresent) === 1 ? 1 : lit.isDeclared != null ? 0 : null,
    has_financial_encumbrance: encRows.length || Number(enc?.isEncumbranceAvailable) === 1 ? 1 : enc?.isEncumbranceDeclared != null ? 0 : null,
  };

  const buildings = list(j.buildingWingUnitSummary).flatMap((b): SectionRow[] => {
    const name = text(b.buildingNameNumber, 200) ?? text(b.advertisedBuildingNameNumber, 200);
    if (!name) return [];
    const res = int(b.residentialUnitCount, 100_000), non = int(b.nonResidentialUnitCount, 100_000), total = int(b.totalUnitCount, 100_000);
    const counted = (res ?? 0) + (non ?? 0) + (total ?? 0) > 0; // older pages leave the unit columns at zero
    return [{
      building_name: name, wing: text(b.buildingWingsNameNumber, 60),
      sanctioned_floors: int(b.noOfBuildingWingFloorSanctioned, 300) || null, habitable_floors: int(b.noOfBuildingWingFloorHabitable, 300) || null,
      residential_units: counted ? res : null, non_residential_units: counted ? non : null, total_units: counted ? total : null,
    }];
  });
  const parking = list(j.buildingWingsParking).flatMap((b) => list(b.buildingWingsDetails).flatMap((w) => list(w.projectBuildingWingsParkingDetails).flatMap((p): SectionRow[] => {
    const type = text(p.projectActivityParticularTypeName, 120);
    const two = int(p.totalNoofParking2Wheelers, 100_000), four = int(p.totalNoofParking4Wheelers, 100_000);
    const total = int(p.totalNoofParking, 100_000) || (two ?? 0) + (four ?? 0);
    if (!type || !total) return [];
    const wing = text(w.buildingWingsNameNumber, 60), building = text(b.buildingNameNumber, 200);
    const allotted = (int(p.allotedParking2Wheelers, 100_000) ?? 0) + (int(p.allotedParking4Wheelers, 100_000) ?? 0);
    return [{ building_name: building && wing ? `${building} ${wing}`.slice(0, 200) : building, parking_type: type, two_wheeler: two, four_wheeler: four, total, allotted: allotted <= total ? allotted : null }];
  })));
  const professionals = list(j.professionals).flatMap((p): SectionRow[] => {
    const type = String(p.professionalTypeName ?? "");
    const name = plain(p.profileName, 300);
    if (!name || /agent/i.test(type)) return [];
    const role = ROLE[type] ?? "other";
    const reg = role === "architect" ? p.architectCoARegistrationNo : role === "engineer" ? p.engineerLicenseNo : role === "chartered_accountant" ? p.caIcaiMembershipNo : null;
    return [{ role, name, registration_no: plain(reg, 120) }];
  });
  const agents = list(j.agents).flatMap((a): SectionRow[] => {
    const name = plain(a.agentName, 300);
    return name ? [{ agent_name: name, agent_rera_no: text(a.reraRegistrationNumber, 40), professional_type: "Real Estate Agent" }] : [];
  });
  const encumbrances = encRows.flatMap((e): SectionRow[] => {
    const lender = plain(e.nameOfTheLender, 300);
    const amount = num(e.securedAmount);
    if (!lender && !amount) return [];
    return [{
      asset_details: plain(e.assetDetailsId, 400), lender, charge_holder: plain(e.nameOfTheTrustee, 300),
      secured_amount: amount != null && amount > 0 && amount < 9e15 ? Math.round(amount) : null, secured_amount_raw: text(e.securedAmount, 60),
      available_in_cersai: e.isAvaialbleInCersaiReport == null ? null : Number(e.isAvaialbleInCersaiReport) === 1 ? 1 : 0,
    }];
  });
  const nonCompliance = list(obj(j.complaintDetails).miscComplaintDetails).flatMap((c): SectionRow[] => {
    const no = text(c.complaintRegistrationNo, 60);
    return no ? [{ complaint_no: no, applied_on: isoDate(c.nonComplianceAppliedDate) }] : [];
  });

  const caseRows: CaseRow[] = [
    ...list(j.complaints).map((c) => ({
      forum: "maharera_complaint", case_no: text(c.complaintRegistrationNo, 120) ?? "", case_type: text(c.complaintTypeName, 160),
      filing_date: isoDate(c.complaintRegistrationDate), status: text(c.complaintStatus, 120), summary: null,
    })),
    ...list(j.appeals).map((a) => ({
      forum: "maharera_appeal", case_no: text(a.appealRegistrationNo, 120) ?? "", case_type: "Appeal", filing_date: isoDate(a.appealRegistrationDate),
      status: text(a.appealStatus, 120), summary: text(a.complaintRegistrationNo, 60) ? `Against complaint ${text(a.complaintRegistrationNo, 60)}` : null,
    })),
    ...cases.map((c) => {
      const court = text(c.courtName, 200) ?? "Court not named";
      return {
        forum: forumOf(court), case_no: text(c.caseNumber, 120) ?? "", case_type: "Declared by the promoter on MahaRERA", filing_date: null,
        status: text(c.presentStatusName, 120), summary: `${court}${text(c.litigationYear, 4) ? `, ${text(c.litigationYear, 4)}` : ""}`.slice(0, 600),
      };
    }),
  ];
  const seenCases = new Set<string>();

  return {
    reraId,
    sourceUrl: /^https:\/\//.test(String(j.project_link ?? "")) ? String(j.project_link) : null,
    fetchedAt: istToUtcSql(j.scraped_at),
    details,
    sections: {
      rera_buildings: dedupe(buildings, (r) => JSON.stringify(r.wing ? [r.building_name, r.wing] : Object.values(r))).slice(0, MAX_SECTION_ROWS),
      rera_parking: parking.slice(0, MAX_SECTION_ROWS),
      rera_professionals: dedupe(professionals, (r) => `${r.role}|${r.name}`).slice(0, MAX_SECTION_ROWS),
      rera_agents: dedupe(agents, (r) => `${r.agent_rera_no ?? r.agent_name}`).slice(0, MAX_SECTION_ROWS),
      rera_encumbrances: dedupe(encumbrances, (r) => Object.values(r).join("|")).slice(0, MAX_SECTION_ROWS),
      rera_non_compliance: dedupe(nonCompliance, (r) => `${r.complaint_no}|${r.applied_on}`).slice(0, MAX_SECTION_ROWS),
    },
    cases: caseRows.filter((c) => {
      const k = `${c.forum}|${c.case_no.toLowerCase()}`;
      if (!c.case_no || seenCases.has(k)) return false;
      seenCases.add(k);
      return true;
    }),
    address: composeAddress([street, locality, village, taluka], pincode),
    geo,
  };
}

/* ---------------------------------------------------------------- geotag checks */
export type LatLng = { lat: number; lng: number };
export type Centre = LatLng & { n: number };

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
export function centres(points: (LatLng & { key: string | null })[]): Map<string, Centre> {
  const by = new Map<string, LatLng[]>();
  for (const p of points) if (p.key) (by.get(p.key) ?? by.set(p.key, []).get(p.key)!).push(p);
  return new Map([...by].map(([k, v]) => [k, { lat: median(v.map((x) => x.lat)), lng: median(v.map((x) => x.lng)), n: v.length }]));
}
export function metres(a: LatLng, b: LatLng): number {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2;
  return 12_742_000 * Math.asin(Math.sqrt(h));
}

/** How far a geotag may be trusted, from its distance to the middle of the project's PIN code (else its taluka). */
export function scoreGeotag(p: LatLng, pin: Centre | undefined, taluka: Centre | undefined): { score: number; basis: string; distanceM: number | null } | null {
  if (pin && pin.n >= 3) {
    const d = Math.round(metres(p, pin));
    const score = d <= 2000 ? 0.9 : d <= 4000 ? 0.78 : d <= 8000 ? 0.6 : null;
    return score == null ? null : { score, basis: "pincode", distanceM: d };
  }
  if (taluka && taluka.n >= 5) {
    const d = Math.round(metres(p, taluka));
    const score = d <= 15_000 ? 0.72 : d <= 30_000 ? 0.55 : null;
    return score == null ? null : { score, basis: "taluka", distanceM: d };
  }
  return { score: 0.55, basis: "none", distanceM: null };
}
