import type { FilterSpec, ParsedFilters } from "@/lib/admin-filters";
import type { PendingLitigationFilter } from "@/lib/sources/litigation";
import type { ConflictFilter } from "@/lib/sources/review";

export const REVIEW_TABS = ["litigation", "conflicts", "location"] as const;
export type ReviewTab = (typeof REVIEW_TABS)[number];
export const LIT_METHODS = ["rera_no", "cin_or_name_address", "legal_name", "fuzzy_name", "manual"] as const;
export const LIT_FORUMS = ["maharera_complaint", "maharera_appeal", "ecourts_district", "high_court", "nclt", "ibbi", "consumer_commission"] as const;

export function reviewSpec(conflictSources: string[]) {
  return {
    q: true,
    dates: true,
    score: { min: 0, max: 1 },
    selects: { tab: REVIEW_TABS, method: LIT_METHODS, forum: LIT_FORUMS, source: conflictSources },
  } satisfies FilterSpec;
}

export const tabOf = (f: ParsedFilters): ReviewTab => (f.sel.tab as ReviewTab | null) ?? "litigation";

export function litFilter(f: ParsedFilters): PendingLitigationFilter {
  return { q: f.q, method: f.sel.method, forum: f.sel.forum, minConf: f.min, maxConf: f.max, from: f.from, to: f.to };
}

export function conflictFilter(f: ParsedFilters): ConflictFilter {
  return { q: f.q, source: f.sel.source, from: f.from, to: f.to };
}
