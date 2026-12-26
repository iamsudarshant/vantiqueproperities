import type { FilterSpec, ParsedFilters } from "@/lib/admin-filters";
import { FACT_KINDS, type FactFilter } from "@/lib/enrich/facts";

export const FACT_STATUSES = ["pending", "approved", "rejected"] as const;
export const FACT_METHODS = ["rera_id", "name_developer"] as const;

/** Site ids are only known at runtime; anything not an existing site id is ignored. */
export function factSpec(siteIds: number[]) {
  return {
    q: true,
    dates: true,
    selects: { status: FACT_STATUSES, kind: FACT_KINDS, site: siteIds.map(String), method: FACT_METHODS },
    sorts: ["default", "project", "retrieved"],
    defaultDir: "desc",
  } satisfies FilterSpec;
}

export function factFilter(f: ParsedFilters): { status: string; kind: string | null } & FactFilter {
  return {
    status: f.sel.status ?? "pending",
    kind: f.sel.kind ?? null,
    siteId: f.sel.site ? Number(f.sel.site) : null,
    method: f.sel.method ?? null,
    q: f.q,
    from: f.from,
    to: f.to,
    sort: f.sort === "project" || f.sort === "retrieved" ? f.sort : null,
    dir: f.dir,
  };
}
