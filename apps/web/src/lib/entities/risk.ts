/**
 * Agent D (Corporate Registry): risk markers for a promoter. Pure.
 * Stored comma-separated in developers.risk_flags (VARCHAR 300). Unknown inputs never raise a flag.
 */

export type RiskFlag =
  | "status_not_active"
  | "strike_off"
  | "under_liquidation"
  | "many_open_charges"
  | "recent_spv"
  | "incorporated_after_first_registration";

export const RISK_LABEL: Record<RiskFlag, string> = {
  status_not_active: "Company status is not Active",
  strike_off: "Struck off or being struck off",
  under_liquidation: "Under liquidation, liquidated or dissolved",
  many_open_charges: "Many open charges",
  recent_spv: "Incorporated less than 12 months before its first RERA registration",
  incorporated_after_first_registration: "Incorporation date is after its first RERA registration (check the data)",
};

export type RiskInput = {
  companyStatus?: string | null;
  incorporationDate?: string | null; // YYYY-MM-DD
  firstRegistrationDate?: string | null; // YYYY-MM-DD, earliest rera_registrations.registration_date
  charges?: { status: "open" | "satisfied" | "unknown" | string }[];
};

export type RiskOptions = { maxOpenCharges?: number; recentMonths?: number };

const parseDate = (s: string | null | undefined) => {
  if (!s || !/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
  const d = new Date(`${s.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** Adds whole calendar months in UTC. */
function addMonths(d: Date, months: number) {
  const r = new Date(d);
  r.setUTCMonth(r.getUTCMonth() + months);
  return r;
}

export function computeRiskFlags(input: RiskInput, opts: RiskOptions = {}): RiskFlag[] {
  const maxOpen = opts.maxOpenCharges ?? 5;
  const months = opts.recentMonths ?? 12;
  const flags = new Set<RiskFlag>();

  const status = (input.companyStatus ?? "").trim().toUpperCase().replace(/[_-]+/g, " ");
  if (status) {
    const struck = /STRIK|STRUCK/.test(status);
    const liquid = /LIQUIDAT|DISSOLV|WOUND UP|WINDING UP|INSOLVEN|CIRP/.test(status);
    if (struck) flags.add("strike_off");
    if (liquid) flags.add("under_liquidation");
    if (!/^ACTIVE\b/.test(status) || struck || liquid) flags.add("status_not_active");
  }

  const open = (input.charges ?? []).filter((c) => c.status === "open").length;
  if (open > maxOpen) flags.add("many_open_charges");

  const inc = parseDate(input.incorporationDate);
  const reg = parseDate(input.firstRegistrationDate);
  if (inc && reg) {
    if (inc > reg) flags.add("incorporated_after_first_registration");
    else if (addMonths(inc, months) > reg) flags.add("recent_spv");
  }
  const order = Object.keys(RISK_LABEL) as RiskFlag[];
  return order.filter((f) => flags.has(f));
}

export const riskFlagsToColumn = (flags: RiskFlag[]) => (flags.length ? flags.join(",").slice(0, 300) : null);
export const riskFlagsFromColumn = (s: string | null | undefined): RiskFlag[] =>
  (s ?? "").split(",").map((x) => x.trim()).filter((x): x is RiskFlag => x in RISK_LABEL);
