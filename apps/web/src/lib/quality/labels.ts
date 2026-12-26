/**
 * Plain-language labels for the enriched profile (pure; shared by the read model, UI and reports).
 */

export const SQFT_PER_SQM = 10.7639;

export function sqmToSqft(sqm: number | null | undefined): number | null {
  return sqm == null || !Number.isFinite(sqm) ? null : Math.round(sqm * SQFT_PER_SQM);
}

/** "1,487.32 sq m (16,009 sq ft)" or "Unavailable". */
export function formatArea(sqm: number | null | undefined): string {
  if (sqm == null || !Number.isFinite(sqm)) return "Unavailable";
  const m = sqm.toLocaleString("en-IN", { maximumFractionDigits: 2 });
  return `${m} sq m (${sqmToSqft(sqm)!.toLocaleString("en-IN")} sq ft)`;
}

export const DOC_CATEGORY_LABEL: Record<string, string> = {
  qpr: "Quarterly progress report",
  form1: "Form 1 (architect's certificate)",
  form2: "Form 2 (engineer's certificate)",
  form3: "Form 3 (CA's certificate)",
  cc: "Commencement certificate",
  oc: "Occupancy certificate",
  title_report: "Title report",
  encumbrance: "Encumbrance",
  sanctioned_plan: "Sanctioned plan",
  layout_plan: "Layout plan",
  registration_certificate: "Registration certificate",
  other: "Other",
};

export const FORUM_LABEL: Record<string, string> = {
  maharera_complaint: "MahaRERA complaint",
  maharera_appeal: "MahaRERA appellate tribunal",
  ecourts_district: "District court",
  high_court: "Bombay High Court",
  nclt: "NCLT",
  ibbi: "IBBI",
  consumer_commission: "Consumer commission",
};

export const PROFESSIONAL_ROLE_LABEL: Record<string, string> = {
  architect: "Architect",
  engineer: "Structural engineer",
  chartered_accountant: "Chartered accountant",
  contractor: "Contractor",
  other: "Other professional",
};

export const POI_LABEL: Record<string, string> = {
  rail_station: "Railway station",
  metro_station: "Metro station",
  airport: "Airport",
  school: "School",
  hospital: "Hospital",
  highway: "Highway",
  mall: "Mall",
  other: "Other",
};

/** Yes/No declarations from the MahaRERA filing, phrased for a buyer. */
export function litigationDeclaredLabel(v: boolean | null): string {
  if (v == null) return "Not captured";
  return v ? "Yes: the promoter declared pending litigation on this project" : "No: the promoter declared no pending litigation";
}

export function encumbranceLabel(v: boolean | null): string {
  if (v == null) return "Not captured";
  return v ? "Yes: the land or project carries a financial encumbrance (for example a construction loan)" : "No financial encumbrance declared";
}

/** Neutral wording for promoter risk markers (developers.risk_flags; codes from lib/entities/risk.ts). */
export const RISK_FLAG_LABEL: Record<string, string> = {
  status_not_active: "Company status on the registry is not “Active”",
  strike_off: "The registry records a strike-off (struck off or being struck off)",
  under_liquidation: "The registry records liquidation, dissolution or insolvency proceedings",
  many_open_charges: "More than five open charges (secured loans) are registered",
  recent_spv: "Incorporated less than 12 months before its first RERA registration (common for project companies)",
  incorporated_after_first_registration: "Incorporation date on the registry is after its first RERA registration; the data may need checking",
};

export function riskFlagLabel(code: string): string {
  const k = code.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (RISK_FLAG_LABEL[k]) return RISK_FLAG_LABEL[k];
  const s = code.trim().replace(/[_-]+/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function parseRiskFlags(v: string | null | undefined): string[] {
  return (v ?? "").split(/[,;|]/).map((s) => s.trim()).filter(Boolean);
}

const EVIDENCE_LABEL: Record<string, string> = {
  exact_normalised_name: "Same legal name (spelling variants)",
  former_name: "Former company name",
  shared_cin: "Same corporate identity number (CIN)",
  shared_pan: "Same PAN",
  shared_address: "Same registered address",
  shared_director: "Shared director",
  manual: "Editor decision",
};

export type EvidenceLookup = { dinName?: (din: string) => string | undefined; devName?: (id: number) => string | undefined };

/** DINs referenced by `shared_director:<DIN>` evidence, so callers can look up director names. */
export function evidenceDins(json: string | null | undefined): string[] {
  return evidenceItems(json).flatMap((e) => {
    const t = String(e.type ?? "");
    const m = /^shared_director:(\d{8})$/.exec(t);
    return m ? [m[1]] : t === "shared_director" && /^\d{8}$/.test(String(e.value ?? "")) ? [String(e.value)] : [];
  });
}

function evidenceItems(json: string | null | undefined): Array<Record<string, unknown>> {
  if (!json) return [];
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return [];
  }
  if (v && typeof v === "object" && !Array.isArray(v) && Array.isArray((v as Record<string, unknown>).evidence)) v = (v as Record<string, unknown>).evidence;
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
}

/**
 * Summarises developer_groups.linking_evidence_json (lib/entities/cluster.ts evidenceJson: {evidence: [{type, value,
 * developer_ids, confidence}]}) into short sentences. PAN values are never printed; DINs and developer ids are
 * resolved to names when a lookup is given. Duplicate sentences are merged.
 */
export function summariseLinkingEvidence(json: string | null | undefined, lookup: EvidenceLookup = {}): string[] {
  const out = new Set<string>();
  for (const e of evidenceItems(json)) {
    const rawType = String(e.type ?? e.kind ?? "evidence");
    const [type, typeArg] = rawType.includes(":") ? [rawType.slice(0, rawType.indexOf(":")), rawType.slice(rawType.indexOf(":") + 1)] : [rawType, ""];
    const label = EVIDENCE_LABEL[type] ?? (type.charAt(0).toUpperCase() + type.slice(1)).replace(/_/g, " ");
    const value = e.value == null ? "" : String(e.value);
    let detail = "";
    if (type === "shared_director") {
      const din = typeArg || value;
      const name = lookup.dinName?.(din);
      detail = name ? `${name} (DIN ${din})` : `DIN ${din}`;
    } else if (type === "shared_cin" || type === "shared_address" || type === "former_name") {
      detail = value;
    }
    const ids = Array.isArray(e.developer_ids) ? (e.developer_ids as unknown[]).map(Number).filter(Number.isFinite) : [];
    const names = lookup.devName ? ids.map((id) => lookup.devName!(id)).filter((x): x is string => !!x) : [];
    out.add(`${label}${detail ? `: ${detail}` : ""}${names.length > 1 ? ` (links ${names.slice(0, 4).join(", ")}${names.length > 4 ? ` and ${names.length - 4} more` : ""})` : ""}`);
  }
  return [...out].slice(0, 10);
}

/** "2026-Q2" → "Apr–Jun 2026". */
export function quarterLabel(q: string): string {
  const m = /^(\d{4})-Q([1-4])$/.exec(q);
  if (!m) return q;
  const names = ["Jan–Mar", "Apr–Jun", "Jul–Sep", "Oct–Dec"];
  return `${names[Number(m[2]) - 1]} ${m[1]}`;
}

/** "0.7" → "70%". */
export function pct(conf: number | null | undefined): string {
  return conf == null ? "not recorded" : `${Math.round(conf * 100)}%`;
}
