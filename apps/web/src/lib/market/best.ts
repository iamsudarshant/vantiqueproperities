/**
 * Best PUBLIC price for a project (docs/MARKET_DATA.md → "Public display"). Pure.
 *
 * Only these bases may be shown, strongest first:
 *   verified        – staff-verified configuration rows (e.g. from the MahaRERA filing / allotment documents)
 *   developer_claim – the developer's own site or publication (approved enrichment facts or manual entries)
 *   staff_cited     – other staff-entered configuration rows with a cited source
 *   manual_cited    – a staff member read it on a cited page whose terms allow display (e.g. Housiey, MPE)
 *   portal_listed   – an automated read of a portal the owner cleared for display (Housiey only, decision 2026-11-17)
 * Other automated portal reads (MPE) and internal-only portals are never candidates.
 *
 * A stronger basis always wins over a newer weaker one (never replace verified data with lower confidence).
 * Within the chosen basis the most recent source group wins; its rows are combined into one min–max range.
 */
import { priceLabel } from "./sources";

export type PublicBasis = "verified" | "developer_claim" | "staff_cited" | "manual_cited" | "portal_listed";

export type PriceCandidate = {
  basis: PublicBasis;
  /** Rows with the same group come from one source reading (one page/entry on one day). */
  group: string;
  priceMin: number | null;
  priceMax: number | null;
  sourceName: string;
  sourceUrl: string | null;
  /** YYYY-MM-DD */
  asOf: string;
  priceBasis?: "all_inclusive" | "base" | "unknown";
};

export type PublicPrice = {
  priceMin: number;
  priceMax: number | null;
  basis: PublicBasis;
  sourceName: string;
  sourceUrl: string | null;
  asOf: string;
  priceBasis: "all_inclusive" | "base" | "unknown";
  label: string;
};

const RANK: Record<PublicBasis, number> = { verified: 4, developer_claim: 3, staff_cited: 2, manual_cited: 2, portal_listed: 1 };

export function bestPublicPrice(cands: PriceCandidate[]): PublicPrice | null {
  const priced = cands.filter((c) => c.priceMin != null && c.priceMin > 0);
  if (!priced.length) return null;
  const top = Math.max(...priced.map((c) => RANK[c.basis]));
  const tier = priced.filter((c) => RANK[c.basis] === top);
  const groups = new Map<string, PriceCandidate[]>();
  for (const c of tier) groups.set(c.group, [...(groups.get(c.group) ?? []), c]);
  // Most recent group; a tie on date prefers the stronger basis label (staff_cited before manual_cited), then group key.
  const ordered = [...groups.values()].sort((a, b) => {
    const da = maxDate(a);
    const db = maxDate(b);
    if (da !== db) return db.localeCompare(da);
    if (a[0].basis !== b[0].basis) return a[0].basis === "staff_cited" ? -1 : 1;
    return a[0].group.localeCompare(b[0].group);
  });
  const g = ordered[0];
  const vals = g.flatMap((c) => [c.priceMin, c.priceMax]).filter((x): x is number => x != null && x > 0);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const head = g.find((c) => c.sourceUrl) ?? g[0];
  const asOf = maxDate(g);
  const priceBasis = g.every((c) => c.priceBasis === g[0].priceBasis) ? g[0].priceBasis ?? "unknown" : "unknown";
  return {
    priceMin: min, priceMax: max === min ? null : max, basis: head.basis, sourceName: head.sourceName, sourceUrl: head.sourceUrl, asOf, priceBasis,
    label: priceLabel(head.basis, head.sourceName, asOf),
  };
}

function maxDate(g: PriceCandidate[]): string {
  return g.map((c) => c.asOf).sort().at(-1) ?? "";
}
