/**
 * Licensed-feed listing vs MahaRERA unit types (Agent F), pure. MahaRERA wins every disagreement: the comparison
 * only produces conflicts to log; it never changes a registry value.
 *
 * Mismatches logged:
 *  - config_missing_in_rera: the listing advertises a configuration (e.g. "3 BHK") that the RERA filing does not have
 *  - carpet_area: claimed carpet area differs from the nearest RERA carpet area of the same configuration by > 5%
 *  - possession: claimed possession month differs from the RERA proposed completion month by more than one month
 */
import { parseMonth } from "./csv";

export const CARPET_TOLERANCE = 0.05;

/**
 * Canonical configuration key: "1RK", "1BHK", "2.5BHK", "STUDIO", "SHOP", "OFFICE"; null when unrecognised.
 * Accepts portal labels ("2 BHK Apartment", "2.5BHK", "1 R.K.") and RERA apartment types ("2BHK", "1 RK", "Shop").
 */
export function configKey(label: string | null | undefined): string | null {
  const v = (label ?? "")
    .toUpperCase()
    .replace(/\bR\s*\.\s*K\b\.?/g, "RK")
    .replace(/\bB\s*\.\s*H\s*\.\s*K\b\.?/g, "BHK")
    .replace(/\s+/g, " ")
    .trim();
  if (!v) return null;
  const m = v.match(/(\d+ 1\/2|\d+(?:\.5)?)\s*-?\s*(BHK|BH|BEDROOMS?|BEDS?|RK)\b/);
  if (m) {
    const n = Number(m[1].replace(/ 1\/2$/, ".5"));
    return `${n}${m[2] === "RK" ? "RK" : "BHK"}`;
  }
  if (/\bSTUDIO\b/.test(v)) return "STUDIO";
  if (/\bSHOP\b/.test(v)) return "SHOP";
  if (/\bOFFICE\b/.test(v)) return "OFFICE";
  return null;
}

export type ReraUnitType = { apartmentType: string; carpetAreaSqft: number | null };
export type ListingForCompare = {
  id?: number;
  portal: string;
  configLabel: string | null;
  carpetSqftClaimed: number | null;
  possessionClaimed: string | null;
};
export type ReraContext = { reraId: string; unitTypes: ReraUnitType[]; proposedCompletion: string | null };

export type MarketConflict = {
  field: string;
  kind: "config_missing_in_rera" | "carpet_area" | "possession";
  reraValue: string | null;
  listingValue: string;
  portal: string;
  detail: string;
};

function monthsApart(a: string, b: string): number {
  const [ya, ma] = a.split("-").map(Number);
  const [yb, mb] = b.split("-").map(Number);
  return Math.abs((ya - yb) * 12 + (ma - mb));
}

/** Compare one listing row with the RERA unit types of its registration. */
export function compareListing(l: ListingForCompare, rera: ReraContext): MarketConflict[] {
  const out: MarketConflict[] = [];
  const key = configKey(l.configLabel);
  const reraKeys = new Map<string, number[]>();
  for (const u of rera.unitTypes) {
    const k = configKey(u.apartmentType);
    if (!k) continue;
    const list = reraKeys.get(k) ?? [];
    if (u.carpetAreaSqft != null && u.carpetAreaSqft > 0) list.push(u.carpetAreaSqft);
    reraKeys.set(k, list);
  }

  // Configuration / carpet area: only when RERA unit types are known and the label is recognisable.
  if (key && reraKeys.size > 0) {
    const areas = reraKeys.get(key);
    if (!areas) {
      out.push({
        field: `unit_type.config[${key}]`,
        kind: "config_missing_in_rera",
        reraValue: [...reraKeys.keys()].sort().join(", "),
        listingValue: l.configLabel ?? key,
        portal: l.portal,
        detail: `${key} is advertised but the MahaRERA filing lists only ${[...reraKeys.keys()].sort().join(", ")}`,
      });
    } else if (l.carpetSqftClaimed != null && l.carpetSqftClaimed > 0 && areas.length) {
      const nearest = areas.reduce((a, b) => (Math.abs(b - l.carpetSqftClaimed!) < Math.abs(a - l.carpetSqftClaimed!) ? b : a));
      const diff = Math.abs(l.carpetSqftClaimed - nearest) / nearest;
      if (diff > CARPET_TOLERANCE) {
        out.push({
          field: `unit_type.carpet_area_sqft[${key}]`,
          kind: "carpet_area",
          reraValue: nearest.toFixed(2),
          listingValue: l.carpetSqftClaimed.toFixed(2),
          portal: l.portal,
          detail: `claimed ${l.carpetSqftClaimed} sq ft vs MahaRERA ${nearest} sq ft (${(diff * 100).toFixed(1)}% off; tolerance 5%)`,
        });
      }
    }
  }

  // Possession claim vs proposed (revised) completion.
  const claimed = parseMonth(l.possessionClaimed);
  const reraMonth = rera.proposedCompletion ? rera.proposedCompletion.slice(0, 7) : null;
  if (claimed && reraMonth && monthsApart(claimed, reraMonth) > 1) {
    out.push({
      field: "proposed_completion",
      kind: "possession",
      reraValue: rera.proposedCompletion,
      listingValue: l.possessionClaimed ?? claimed,
      portal: l.portal,
      detail: `possession claimed ${claimed} vs MahaRERA proposed completion ${reraMonth}`,
    });
  }
  return out;
}
