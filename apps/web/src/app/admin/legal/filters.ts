import type { FilterSpec, ParsedFilters } from "@/lib/admin-filters";
import { query } from "@/lib/db";
import { FORUMS, type LegalQueueFilter } from "@/lib/legal/store";

export const LEGAL_STATUSES = ["pending", "accepted", "rejected"] as const;
export const LEGAL_METHODS = ["cin_or_name_address", "legal_name", "fuzzy_name", "rera_no", "manual"] as const;

export function legalSpec(sources: string[]) {
  return {
    q: true,
    dates: true,
    score: { min: 0, max: 1 },
    selects: { status: LEGAL_STATUSES, source: sources, method: LEGAL_METHODS, forum: FORUMS },
    sorts: ["default", "confidence", "order_date", "fetched"],
  } satisfies FilterSpec;
}

export function legalFilter(f: ParsedFilters): { status: (typeof LEGAL_STATUSES)[number]; source: string | null } & LegalQueueFilter {
  return {
    status: (f.sel.status as (typeof LEGAL_STATUSES)[number] | null) ?? "pending",
    source: f.sel.source,
    method: f.sel.method,
    forum: f.sel.forum,
    q: f.q,
    minConf: f.min,
    maxConf: f.max,
    from: f.from,
    to: f.to,
    sort: f.sort === "confidence" || f.sort === "order_date" || f.sort === "fetched" ? f.sort : null,
    dir: f.dir,
  };
}

/** Distinct source codes present in the queue (the allowlist for the source filter). */
export async function legalSourceCodes(): Promise<string[]> {
  return (await query<{ s: string }>("SELECT DISTINCT source_code s FROM litigation WHERE source_code IS NOT NULL")).map((r) => r.s);
}
