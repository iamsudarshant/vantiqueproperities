/**
 * Pure helpers over one SCHEMA.md extraction payload (data/projects-extract/SCHEMA.md):
 *  - flattenPayload: every leaf → an extracted_fields row (verbatim + normalized, tile, confidence, review status);
 *    unknown camelCase keys are kept generically, never dropped;
 *  - toCapture: a typed view of the sections the merge / consolidation / risk steps need, tolerant of the three page
 *    layouts (2017 4-column buildings, apartment-type units, floor-type unit summaries) and the extractors' key variants.
 * Rules (spec §6): unreadable values are never guessed (candidates are kept as notes, never as values); values the
 * extractor describes as inferred / uncertain are low confidence and go to manual review.
 */
import {
  checkCoords, cleanText, isBlank, isSpellingVariant, isMaskedAccount, isSensitivePath, landAreasAllEqualFlag, nameKey, normalizeField, normalizeRegistrationNo,
  parkingTotalMismatch, parseDate, parseDateTime, parseInteger, parseNumber, parseParkingType, parseYesNo, sameName, type CoordCheck, type Flag,
} from "./normalize";

export type Payload = Record<string, unknown>;
export type Unreadable = { field: string; tile: number | null; reason: string; candidate: unknown };
export type VerificationStatus = "unverified" | "verified" | "conflict" | "manual_review" | "rejected";

/** Base confidence per engine (0–1). */
export const ENGINE_CONFIDENCE: Record<string, number> = {
  "claude-session": 0.85, "claude-verifier": 0.95, "claude-vision": 0.8, tesseract: 0.6, "pdf-text": 0.9, docx: 0.9, xlsx: 0.9,
};
export const LOW_CONFIDENCE = 0.3;
export const UNREADABLE_CONFIDENCE = 0.1;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObj) : []);

/* ------------------------------------------------------------------ unreadable entries */

export function unreadableList(p: Payload): Unreadable[] {
  return arr(p.unreadable).map((u) => ({
    field: String(u.field ?? ""), tile: u.tile == null ? null : Number(u.tile), reason: String(u.reason ?? ""), candidate: u.candidate ?? null,
  })).filter((u) => u.field);
}

/** Expand "units.rows[0..2]" → prefixes "units.rows[0]", "units.rows[1]", "units.rows[2]". */
function expandField(field: string): string[] {
  const m = /^(.*)\[(\d+)\s*(?:\.\.|-|–)\s*(\d+)\](.*)$/.exec(field.trim());
  if (!m) return [field.trim().replace(/\s+/g, "")];
  const out: string[] = [];
  for (let i = Number(m[2]); i <= Number(m[3]) && out.length < 500; i++) out.push(`${m[1]}[${i}]${m[4]}`.replace(/\s+/g, ""));
  return out;
}

/** Returns a matcher: the unreadable entry that covers a leaf path (exact, ancestor, or a "[n]" row covering its cells). */
export function unreadableMatcher(entries: Unreadable[]): (path: string) => Unreadable | null {
  const list = entries.flatMap((e) => expandField(e.field).map((f) => ({ f, e })));
  return (path: string) => {
    for (const { f, e } of list) {
      if (path === f || path.startsWith(`${f}.`) || path.startsWith(`${f}[`)) return e;
    }
    return null;
  };
}

/** True if a section (e.g. "financialEncumbrance.rows") or any row in it is listed as unreadable. */
export function sectionHasUnreadable(entries: Unreadable[], section: string): boolean {
  return entries.some((e) => e.field === section || e.field.startsWith(`${section}.`) || e.field.startsWith(`${section}[`) || section.startsWith(`${e.field}.`));
}

/* ------------------------------------------------------------------ inferred / uncertain observations */

const DOUBT_RE = /\b(inferred|uncertain|not (?:fully )?certain|likely|not seen|unclear|ambiguous|possibly|guess)\b|\bO vs 0\b|\b0 vs O\b|\bI vs l\b/i;

export function doubtfulObservations(p: Payload): string[] {
  return (Array.isArray(p.otherObservations) ? p.otherObservations : []).map(String).filter((o) => DOUBT_RE.test(o));
}

/** A value is "inferred" when its own text says so, or a doubtful observation quotes it. */
export function isInferredValue(value: string | null, observations: string[]): boolean {
  if (!value) return false;
  if (DOUBT_RE.test(value)) return true;
  if (value.length < 2) return false;
  return observations.some((o) => o.includes(`'${value}'`) || o.includes(`"${value}"`) || o.includes(`‘${value}’`) || o.includes(`“${value}”`));
}

/* ------------------------------------------------------------------ flattening */

export type FieldRow = {
  fieldPath: string;
  section: string;
  original: string | null;
  normalized: string | null;
  unit: string | null;
  tile: string | null;
  confidence: number;
  sensitive: boolean;
  status: VerificationStatus;
  note: string | null;
};

const SKIP_KEYS = new Set(["_tile", "_row"]);

/**
 * Every leaf of the payload as a field row. Arrays of strings are leaves per index. `unreadable` and
 * `otherObservations` entries are kept too (section "meta"), so nothing visible is ever dropped.
 */
export function flattenPayload(p: Payload, engine = "claude-session"): FieldRow[] {
  const base = ENGINE_CONFIDENCE[engine] ?? 0.5;
  const unread = unreadableList(p);
  const match = unreadableMatcher(unread);
  const doubts = doubtfulObservations(p);
  const rows: FieldRow[] = [];
  const visit = (v: unknown, path: string, section: string, tile: string | null) => {
    if (isObj(v)) {
      const t = v._tile != null ? String(v._tile) : tile;
      for (const [k, child] of Object.entries(v)) {
        if (SKIP_KEYS.has(k)) continue;
        visit(child, path ? `${path}.${k}` : k, section || k, t);
      }
      return;
    }
    if (Array.isArray(v)) {
      if (!v.length) {
        rows.push(leaf(path, section, tile, "[]"));
        return;
      }
      v.forEach((child, i) => visit(child, `${path}[${i}]`, section, tile));
      return;
    }
    rows.push(leaf(path, section, tile, v));
  };
  const leaf = (path: string, section: string, tile: string | null, raw: unknown): FieldRow => {
    const original = raw === null || raw === undefined ? null : String(raw);
    const n = raw === "[]" ? { value: null, unit: null, flags: [] as Flag[], sensitive: false } : normalizeField(path, raw);
    const sensitive = n.sensitive || isSensitivePath(path) || (/account/i.test(path) && isMaskedAccount(raw));
    let status: VerificationStatus = "unverified";
    let confidence = base;
    const notes: string[] = [];
    const u = section === "unreadable" ? null : match(path);
    if (u) {
      status = "manual_review";
      confidence = UNREADABLE_CONFIDENCE;
      notes.push(`unreadable: ${u.reason}`);
      if (u.candidate != null && u.candidate !== "") notes.push(`candidate (not a value): ${String(u.candidate)}`);
    } else if (section !== "otherObservations" && section !== "unreadable" && isInferredValue(cleanText(original), doubts)) {
      status = "manual_review";
      confidence = Math.min(confidence, LOW_CONFIDENCE);
      notes.push("value described as inferred/uncertain by the extractor");
    }
    if (n.flags.length) {
      status = status === "unverified" ? "manual_review" : status;
      notes.push(...n.flags.map((f) => f.message));
    }
    if (section === "unreadable" || section === "otherObservations") confidence = base;
    return {
      fieldPath: path.slice(0, 255), section: section.slice(0, 60), original: sensitive ? original : original, normalized: sensitive ? null : n.value, unit: n.unit,
      tile: tile ?? (u?.tile != null ? String(u.tile) : null), confidence: Math.round(confidence * 100) / 100, sensitive, status,
      note: notes.length ? notes.join("; ").slice(0, 1000) : null,
    };
  };
  for (const [k, v] of Object.entries(p)) {
    if (k === "file" || k === "viewId") continue;
    visit(v, k, k, null);
  }
  return rows;
}

/* ------------------------------------------------------------------ typed capture */

/** First present key among aliases (extractors vary key names between page layouts). */
export function pick(o: Record<string, unknown> | null | undefined, ...keys: string[]): unknown {
  if (!o) return undefined;
  for (const k of keys) if (o[k] !== undefined) return o[k];
  return undefined;
}
const pickRe = (o: Record<string, unknown>, re: RegExp): unknown => {
  for (const [k, v] of Object.entries(o)) if (re.test(k)) return v;
  return undefined;
};

export type SectionState = "present" | "empty" | "hidden" | "collapsed" | "absent";
export type Cited = { section: string; tile: number | null };

export type ComplaintDirection = "against_promoter" | "by_promoter" | "regulator" | "ambiguous";
export type Complaint = { no: string | null; date: string | null; complainant: string | null; respondent: string | null; status: string | null; direction: ComplaintDirection; respondentIsOtherCompany: boolean };
export type Appeal = { no: string | null; complaintRef: string | null; date: string | null; appellant: string | null; respondent: string | null; status: string | null; direction: ComplaintDirection };
export type CourtCase = { court: string | null; caseNumber: string | null; year: string | null; status: string | null; isPlaceholder: boolean };
export type BuildingRow = { name: string | null; wing: string | null; sanctionedFloors: number | null; habitableFloors: number | null; sanctionedApartments: number | null; ccIssuedUpto: string | null; unreadable: boolean };
export type UnitRow = { building: string | null; wing: string | null; apartmentType: string | null; carpetAreaSqm: number | null; count: number | null; floorType: string | null; residential: number | null; nonResidential: number | null; total: number | null; unreadable: boolean };
export type ParkingRow = { building: string | null; typeRaw: string | null; type: string | null; twoWheeler: number | null; fourWheeler: number | null; total: number | null; allotted: number | null; unreadable: boolean };
export type DocRow = { section: string; type: string | null; fileName: string | null; uploadedAt: string | null };
export type EncRow = { assetDetails: string | null; lender: string | null; chargeHolder: string | null; securedAmount: number | null; securedAmountRaw: string | null; availableInCersai: boolean | null };

export type Capture = {
  registrationNo: string | null;
  viewId: string | null;
  file: string | null;
  tiles: Record<string, number | null>;
  basic: {
    projectName: string | null; projectType: string | null; status: string | null; registrationDate: string | null;
    originalCompletion: string | null; revisedCompletion: string | null;
    /** false when the page has no revised-completion field or shows it blank (not applicable, not missing evidence). */
    revisedCompletionApplicable: boolean;
    planningAuthority: string | null; planningAuthorityFullName: string | null;
  };
  land: { ctsSurveyNo: string | null; approvedLayoutAreaSqm: number | null; projectLandAreaSqm: number | null; permissibleBuiltupSqm: number | null; sanctionedBuiltupSqm: number | null; rgOpenSpaceSqm: number | null };
  address: { address: string | null; street: string | null; locality: string | null; district: string | null; taluka: string | null; village: string | null; pincode: string | null; boundaries: Record<"east" | "west" | "north" | "south", string | null>; coords: CoordCheck; coordsRaw: { lat: string | null; lng: string | null } };
  promoter: { type: string | null; name: string | null; cin: string | null; llpin: string | null; gstin: string | null; typeInferred: boolean };
  persons: { name: string; designation: string | null; din: string | null }[];
  landowners: { typesChecked: string[]; rows: { name: string | null; type: string | null; share: string | null }[] };
  documents: DocRow[];
  ccNa: { rows: number; withDetails: number };
  investorOtherThanPromoter: boolean | null;
  litigation: { declared: boolean | null; cases: CourtCase[] };
  buildings: { state: SectionState; rows: BuildingRow[]; total: number | null; hiddenRows: number };
  units: { state: SectionState; format: "types" | "floor"; rows: UnitRow[]; hiddenRows: number; totals: { residential: number | null; nonResidential: number | null; total: number | null } };
  parking: { state: SectionState; rows: ParkingRow[]; hiddenRows: number };
  encumbrance: { declared: boolean | null; state: SectionState; rows: EncRow[] };
  bank: { name: string | null; ifsc: string | null };
  conveyance: { legalEntity: string | null; legalSociety: string | null };
  complaints: { state: SectionState; rows: Complaint[] };
  appeals: { state: SectionState; rows: Appeal[] };
  nonCompliance: { complaintNumber: string | null; appliedDate: string | null; order: string | null }[];
  /** Registered Agent(s) section (professional name, MahaRERA certificate no., type). */
  agents: { name: string; reraNo: string | null; type: string | null }[];
  unreadable: Unreadable[];
  flags: (Flag & { field: string })[];
};

const txt = (v: unknown) => cleanText(v);
const int = (v: unknown) => parseInteger(v);

function sectionState(p: Payload, key: string, rowsKey = "rows", unread: Unreadable[] = []): SectionState {
  const s = p[key];
  if (s === undefined) return "absent";
  if (s === "collapsed") return "collapsed";
  const rows = isObj(s) ? s[rowsKey] : Array.isArray(s) ? s : undefined;
  if (isObj(s) && s[rowsKey] === null) return "hidden";
  const list = Array.isArray(rows) ? rows : [];
  if (sectionHasUnreadable(unread, `${key}.${rowsKey}`) || sectionHasUnreadable(unread, key) && !list.length) return list.length ? "present" : "hidden";
  return list.length ? "present" : "empty";
}

/** Promoter keys used to tell complaint direction (normalized name; CIN/GSTIN when printed in the party text). */
export function partyDirection(complainant: string | null, respondent: string | null, promoter: { name: string | null; cin: string | null; gstin: string | null }): ComplaintDirection {
  const isPromoter = (party: string | null) => {
    if (!party) return false;
    const up = party.toUpperCase();
    if (promoter.cin && up.includes(promoter.cin)) return true;
    if (promoter.gstin && up.includes(promoter.gstin)) return true;
    const pk = nameKey(promoter.name);
    if (!pk) return false;
    return party.split(/,|\/|\band\b/i).some((x) => {
      const k = nameKey(x);
      return k.length > 2 && (k === pk || k.includes(pk) || pk.includes(k));
    });
  };
  const c = isPromoter(complainant), r = isPromoter(respondent);
  if (r && !c) return /^maharera$/i.test(complainant?.trim() ?? "") ? "regulator" : "against_promoter";
  if (c && !r) return "by_promoter";
  if (/^maharera$/i.test(complainant?.trim() ?? "")) return "regulator";
  return "ambiguous";
}

const COMPANY_RE = /\b(PVT|PRIVATE|LTD|LIMITED|LLP|DEVELOPERS?|BUILDERS?|REALTY|REALTORS?|CONSTRUCTIONS?|INFRA|ESTATES?|ENTERPRISES?|HOMES|PROPERTIES|CORPORATION|CHSL|CO-OP)\b/i;

export function toCapture(p: Payload): Capture {
  const unread = unreadableList(p);
  const match = unreadableMatcher(unread);
  const doubts = doubtfulObservations(p);
  const flags: Capture["flags"] = [];
  const o = (k: string) => (isObj(p[k]) ? (p[k] as Record<string, unknown>) : {});
  const tiles: Record<string, number | null> = {};
  for (const [k, v] of Object.entries(p)) if (isObj(v) && v._tile != null) tiles[k] = Number(v._tile);

  const basic = o("basic");
  const reg = normalizeRegistrationNo(basic.registrationNumber);
  const revisedRaw = basic.revisedCompletion;
  const land = o("land");
  const addr = o("address");
  const prom = o("promoter");

  const latRaw = addr.latitude == null ? null : String(addr.latitude), lngRaw = addr.longitude == null ? null : String(addr.longitude);
  const coords = match("address.latitude") || match("address.longitude") ? ({ ok: false, lat: null, lng: null, reason: "missing" } as CoordCheck) : checkCoords(latRaw, lngRaw);

  const promoterType = txt(prom.type);
  const promoter = {
    type: promoterType, name: txt(pick(prom, "name", "promoterName", "organisationName", "organizationName")),
    cin: txt(pickRe(prom, /^cin/i))?.toUpperCase() ?? null, llpin: txt(pickRe(prom, /^llpin/i))?.toUpperCase() ?? null,
    gstin: txt(pickRe(prom, /^gstin/i))?.toUpperCase() ?? null,
    typeInferred: !!promoterType && isInferredValue(promoterType, doubts),
  };
  if (match("promoter.gstinNumber")) promoter.gstin = null;

  // Buildings (4-column 2017 layout through the newer layout with habitable floors / sanctioned apartments / CC).
  const bSec = o("buildings");
  const bRows: BuildingRow[] = arr(bSec.rows).map((r, i) => {
    const hidden = !!match(`buildings.rows[${i}]`);
    const name = txt(pick(r, "name", "buildingName", "building"));
    return {
      name: name && isInferredValue(name, doubts) ? null : name, wing: txt(pick(r, "wing", "wingName")),
      sanctionedFloors: int(pick(r, "sanctionedFloors", "proposedFloors")),
      habitableFloors: int(pickRe(r, /habitableFloor/i)), sanctionedApartments: int(pickRe(r, /^sanctionedApartments|^totalApartments|^sanctionedUnits/i)),
      ccIssuedUpto: txt(pickRe(r, /^ccIssuedUp/i)), unreadable: hidden || (!name && !int(r.sanctionedFloors)),
    };
  });

  // Units: apartment-type rows or floor-type summary rows (+ totals).
  const uSec = o("units");
  const uRowsRaw = arr(uSec.rows);
  const floorFormat = /floor/i.test(String(uSec.format ?? "")) || uRowsRaw.some((r) => r.floorType !== undefined || pickRe(r, /^residential/i) !== undefined);
  const uRows: UnitRow[] = uRowsRaw.map((r, i) => {
    const hidden = !!match(`units.rows[${i}]`);
    const apt = txt(r.apartmentType);
    const row: UnitRow = {
      building: txt(pick(r, "building", "buildingName")), wing: txt(r.wing), apartmentType: apt && isInferredValue(apt, doubts) ? null : apt,
      carpetAreaSqm: parseNumber(r.carpetAreaSqm), count: int(pick(r, "count", "numberOfApartments")), floorType: txt(r.floorType),
      residential: int(pick(r, "residential", "residentialUnits")), nonResidential: int(pick(r, "nonResidential", "nonResidentialUnits")),
      total: int(pickRe(r, /^(total|totalApartments|totalUnits)/i)), unreadable: hidden,
    };
    const empty = Object.entries(row).every(([k, v]) => k === "unreadable" || v == null);
    if (empty) row.unreadable = true;
    return row;
  });
  const uTot = isObj(uSec.total) ? uSec.total : {};
  const totals = {
    residential: int(pick(uTot, "residential", "residentialUnits")), nonResidential: int(pick(uTot, "nonResidential", "nonResidentialUnits")),
    total: int(pickRe(uTot, /^(total|totalApartments|totalUnits)/i)) ?? (isObj(uSec.total) ? null : int(uSec.total)),
  };

  // Parking (per building).
  const pSec = o("parking");
  const pRows: ParkingRow[] = [];
  let pHidden = 0;
  arr(pSec.buildings).forEach((b, bi) => {
    arr(b.rows).forEach((r, ri) => {
      const hidden = !!match(`parking.buildings[${bi}].rows[${ri}]`) || !!match(`parking.buildings[${bi}]`);
      if (hidden) pHidden++;
      const two = int(r.twoWheeler), four = int(r.fourWheeler);
      const a2 = int(r.allotted2w), a4 = int(r.allotted4w);
      pRows.push({
        building: txt(pick(b, "building", "buildingName")), typeRaw: txt(r.type), type: parseParkingType(r.type), twoWheeler: two, fourWheeler: four,
        total: int(r.total), allotted: a2 == null && a4 == null ? null : (a2 ?? 0) + (a4 ?? 0), unreadable: hidden,
      });
      const mm = parkingTotalMismatch(r);
      if (mm && !hidden) flags.push({ field: `parking.buildings[${bi}].rows[${ri}].total`, code: "parking_total_mismatch", message: `Parking "${String(r.type)}" total ${mm.total} ≠ sum of type columns ${mm.sum}.` });
    });
  });

  // Documents (names are informational only; never a join key).
  const documents: DocRow[] = [];
  const docSections: [string, string][] = [["documentLibrary", "rows"], ["promoterDocuments", "rows"], ["technicalDocuments", "rows"], ["otherLegalDocuments", "rows"], ["otherTechnicalDocuments", ""], ["proformaAllotment", "rows"], ["proformaAgreementForSale", "rows"]];
  for (const [sec, rk] of docSections) {
    const s = p[sec];
    const rows = rk && isObj(s) ? arr(s[rk]) : Array.isArray(s) ? arr(s) : isObj(s) ? arr(s.rows) : [];
    for (const r of rows) {
      documents.push({
        section: sec, type: txt(pick(r, "type", "documentType")) ?? (sec.startsWith("proforma") ? "Proforma allotment / agreement" : null),
        fileName: txt(pick(r, "fileName", "documentName", "letter", "agreement", "document")), uploadedAt: parseDateTime(r.uploadedAt)?.slice(0, 10) ?? null,
      });
    }
  }

  const cc = arr(o("ccNa").rows);
  const lit = o("litigation");
  const cases: CourtCase[] = arr(lit.rows).map((r) => {
    const court = txt(pick(r, "courtName", "court"));
    const caseNumber = txt(pick(r, "caseNumber", "caseNo"));
    return { court, caseNumber, year: txt(r.caseYear), status: txt(pick(r, "caseStatus", "status")), isPlaceholder: /no litigation/i.test(court ?? "") || (caseNumber == null && court == null) };
  });
  const litDeclared = parseYesNo(lit.answer);
  if (litDeclared === true && cases.length > 0 && cases.every((c) => c.isPlaceholder)) {
    flags.push({ field: "litigation.answer", code: "litigation_yes_no_cases", message: 'Litigation is declared "Yes" but the only row says "NO LITIGATION".' });
  }

  const enc = o("financialEncumbrance");
  const encRows: EncRow[] = arr(enc.rows).map((r) => {
    const amt = txt(r.securedAmount);
    return {
      assetDetails: txt(pickRe(r, /^assetDetails/i)), lender: txt(r.lender), chargeHolder: txt(r.chargeHolder), securedAmount: parseNumber(amt), securedAmountRaw: amt,
      availableInCersai: parseYesNo(r.availableInCersai),
    };
  }).filter((r, i) => !match(`financialEncumbrance.rows[${i}]`) && Object.values(r).some((v) => v != null));
  const encHidden = sectionHasUnreadable(unread, "financialEncumbrance.rows") || sectionHasUnreadable(unread, "financialEncumbrance");
  const encState: SectionState = p.financialEncumbrance === undefined ? "absent" : encRows.length ? "present" : encHidden ? "hidden" : "empty";

  const complaints: Complaint[] = arr(o("complaints").rows).map((r) => {
    const complainant = txt(r.complainant), respondent = txt(r.respondent);
    const direction = partyDirection(complainant, respondent, promoter);
    return {
      no: txt(pick(r, "complaintNo", "complaintNumber")), date: parseDate(r.date), complainant, respondent, status: txt(r.status), direction,
      respondentIsOtherCompany: direction === "ambiguous" && !!respondent && COMPANY_RE.test(respondent) && !sameName(respondent, promoter.name),
    };
  });
  const appeals: Appeal[] = arr(o("appeals").rows).map((r) => {
    const appellant = txt(r.appellant), respondent = txt(r.respondent);
    return { no: txt(r.appealNo), complaintRef: txt(r.complaintRef), date: parseDate(r.date), appellant, respondent, status: txt(r.status), direction: partyDirection(appellant, respondent, promoter) };
  });
  if (complaints.some((c) => c.respondentIsOtherCompany)) {
    flags.push({ field: "complaints.rows", code: "promoter_change", message: "Complaint respondents name a different company from the current promoter (possible promoter change)." });
  }

  // Same entity spelt differently between sections (CC "in the name of", landowners vs promoter).
  const otherNames: [string, unknown][] = [
    ...arr(o("ccNa").rows).flatMap((r, i): [string, unknown][] => [[`ccNa.rows[${i}].inNameOf`, r.inNameOf], [`ccNa.rows[${i}].issuedTo`, r.issuedTo]]),
    ...arr(o("landowners").rows).map((r, i): [string, unknown] => [`landowners.rows[${i}].name`, r.name]),
  ];
  for (const [field, v] of otherNames) {
    if (isSpellingVariant(v, promoter.name)) flags.push({ field, code: "name_spelling", message: `"${String(v)}" differs in spelling from the promoter name "${promoter.name}".` });
  }
  const landFlag = landAreasAllEqualFlag(land);
  if (landFlag) flags.push({ field: "land", ...landFlag });
  for (const r of flattenPayload(p)) {
    if (r.status === "manual_review" && r.note && !/^unreadable/.test(r.note) && !/inferred/.test(r.note)) flags.push({ field: r.fieldPath, code: "check", message: r.note });
  }

  const dirSec = o("directors");
  const persons = arr(dirSec.rows)
    .map((r) => ({ name: txt(r.name) ?? "", designation: txt(r.designation), din: txt(r.din)?.replace(/\D/g, "") || null }))
    .filter((r) => r.name);
  const landowners = o("landowners");

  return {
    registrationNo: reg, viewId: txt(p.viewId), file: txt(p.file), tiles,
    basic: {
      projectName: txt(basic.projectName), projectType: txt(basic.projectType), status: txt(basic.projectStatus), registrationDate: parseDate(basic.registrationDate),
      originalCompletion: parseDate(basic.originalCompletion), revisedCompletion: parseDate(revisedRaw),
      revisedCompletionApplicable: !(revisedRaw === undefined || isBlank(revisedRaw)) || !!match("basic.revisedCompletion"),
      planningAuthority: txt(basic.planningAuthority), planningAuthorityFullName: txt(basic.planningAuthorityFullName),
    },
    land: {
      ctsSurveyNo: txt(land.ctsSurveyNo), approvedLayoutAreaSqm: parseNumber(land.approvedLayoutAreaSqm), projectLandAreaSqm: parseNumber(land.projectLandAreaSqm),
      permissibleBuiltupSqm: parseNumber(land.permissibleBuiltupSqm), sanctionedBuiltupSqm: parseNumber(land.sanctionedBuiltupSqm), rgOpenSpaceSqm: parseNumber(land.rgOpenSpaceSqm),
    },
    address: {
      address: txt(addr.address), street: txt(addr.street), locality: txt(addr.locality), district: txt(addr.district), taluka: txt(addr.taluka), village: txt(addr.village),
      pincode: txt(addr.pincode)?.replace(/\s/g, "") ?? null,
      boundaries: { east: txt(addr.boundaryEast), west: txt(addr.boundaryWest), north: txt(addr.boundaryNorth), south: txt(addr.boundarySouth) },
      coords, coordsRaw: { lat: latRaw, lng: lngRaw },
    },
    promoter,
    persons,
    landowners: {
      typesChecked: Array.isArray(landowners.typesChecked) ? landowners.typesChecked.map(String) : [],
      rows: arr(landowners.rows).map((r) => ({ name: txt(r.name), type: txt(r.type), share: txt(r.share) })).filter((r) => r.name || r.type),
    },
    documents,
    ccNa: { rows: cc.length, withDetails: cc.filter((r) => txt(r.date) || txt(r.issuedTo) || txt(r.inNameOf)).length },
    investorOtherThanPromoter: parseYesNo(o("investorOtherThanPromoter").answer),
    litigation: { declared: litDeclared, cases: cases.filter((c) => !c.isPlaceholder) },
    buildings: { state: sectionState(p, "buildings", "rows", unread), rows: bRows.filter((r) => !r.unreadable), total: int(bSec.total), hiddenRows: bRows.filter((r) => r.unreadable).length },
    units: { state: sectionState(p, "units", "rows", unread), format: floorFormat ? "floor" : "types", rows: uRows.filter((r) => !r.unreadable), hiddenRows: uRows.filter((r) => r.unreadable).length, totals },
    parking: { state: sectionState(p, "parking", "buildings", unread), rows: pRows.filter((r) => !r.unreadable), hiddenRows: pHidden },
    encumbrance: { declared: parseYesNo(enc.answer), state: encState, rows: encRows },
    bank: { name: match("bank.name") ? null : txt(o("bank").name), ifsc: match("bank.ifsc") ? null : txt(o("bank").ifsc)?.toUpperCase() ?? null },
    conveyance: { legalEntity: txt(o("conveyance").legalEntity), legalSociety: txt(o("conveyance").legalSociety) },
    complaints: { state: sectionState(p, "complaints", "rows", unread), rows: complaints },
    appeals: { state: sectionState(p, "appeals", "rows", unread), rows: appeals },
    nonCompliance: arr(o("nonCompliance").rows).map((r) => ({ complaintNumber: txt(r.complaintNumber), appliedDate: parseDate(r.appliedDate), order: txt(pick(r, "order", "orderIfAny")) })),
    agents: arr(o("registeredAgents").rows).flatMap((r) => {
      const name = txt(pick(r, "name", "professionalName"));
      return name ? [{ name, reraNo: txt(pick(r, "reraNo", "certificateNo", "maharera")), type: txt(pick(r, "type", "professionalType")) }] : [];
    }),
    unreadable: unread,
    flags,
  };
}

/** Rows hidden by the banner (or any unreadable row) → the file should be re-screenshotted with the banner closed. */
export function recaptureReason(c: Capture): string | null {
  const parts: string[] = [];
  if (c.buildings.hiddenRows) parts.push(`${c.buildings.hiddenRows} building row(s) hidden`);
  if (c.units.hiddenRows) parts.push(`${c.units.hiddenRows} unit row(s) hidden`);
  if (c.parking.hiddenRows) parts.push(`${c.parking.hiddenRows} parking row(s) hidden`);
  if (c.encumbrance.state === "hidden") parts.push("encumbrance detail hidden");
  const banner = c.unreadable.filter((u) => /banner/i.test(u.reason)).length;
  if (!parts.length && banner >= 3) parts.push(`${banner} values covered by the MahaRERA banner`);
  return parts.length ? `${parts.join("; ")} · recapture with the floating banner closed` : null;
}

/* ------------------------------------------------------------------ verification overlay */

export type OverlayCheck = { field_path: string; extracted?: unknown; observed: unknown; verdict: "confirmed" | "corrected" | "unreadable" | "not_present" | "missing_from_json" | string; tile?: number | null; note?: string };

/** "units.rows[5].building" → ["units", "rows", 5, "building"]. */
export function parsePath(p: string): (string | number)[] {
  const out: (string | number)[] = [];
  for (const part of p.split(".")) {
    const m = /^([^[\]]*)((?:\[\d+\])*)$/.exec(part);
    if (!m) return [];
    if (m[1]) out.push(m[1]);
    for (const idx of m[2].matchAll(/\[(\d+)\]/g)) out.push(Number(idx[1]));
  }
  return out;
}

export function getPath(obj: unknown, p: string): unknown {
  let cur: unknown = obj;
  for (const k of parsePath(p)) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string | number, unknown>)[k];
  }
  return cur;
}

/** Set a leaf only when its parent container exists (never creates rows or sections). */
export function setPath(obj: unknown, p: string, value: unknown): boolean {
  const keys = parsePath(p);
  if (!keys.length) return false;
  let cur: unknown = obj;
  for (const k of keys.slice(0, -1)) {
    if (cur == null || typeof cur !== "object") return false;
    cur = (cur as Record<string | number, unknown>)[k];
  }
  if (cur == null || typeof cur !== "object") return false;
  (cur as Record<string | number, unknown>)[keys[keys.length - 1]] = value;
  return true;
}

/**
 * The payload as the verifier saw it: corrected / missing_from_json values replace the extraction, not_present values
 * become null. The original payload object is not modified (L1 stays as extracted).
 */
export function applyOverlay(p: Payload, checks: OverlayCheck[]): Payload {
  const copy = JSON.parse(JSON.stringify(p)) as Payload;
  for (const c of checks) {
    if (/\.length$/.test(c.field_path)) continue;
    if (c.verdict === "corrected" || c.verdict === "missing_from_json") {
      if (c.observed !== undefined && c.observed !== null) setPath(copy, c.field_path, c.observed);
    } else if (c.verdict === "not_present") {
      // Verified absence is a legible fact ("not on the page"): kept so a different capture's value becomes a conflict.
      if (setPath(copy, c.field_path, null)) copy._notPresent = [...((copy._notPresent as string[] | undefined) ?? []), c.field_path];
    }
  }
  return copy;
}
