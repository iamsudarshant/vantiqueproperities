import type { FilterSpec, ParsedFilters } from "@/lib/admin-filters";
import { ASSET_RIGHTS, ASSET_TYPES, REVIEW_STATUSES, type AssetFilter, type AssetType, type ReviewStatus } from "@/lib/assets/admin";

export function assetSpec(developerIds: number[]) {
  return {
    q: true,
    dates: true,
    selects: { status: [...REVIEW_STATUSES, "all"], type: ASSET_TYPES, developer: developerIds.map(String), rights: ASSET_RIGHTS },
    sorts: ["id"],
  } satisfies FilterSpec;
}

export function assetFilter(f: ParsedFilters): Omit<AssetFilter, "page" | "size"> {
  return {
    status: (f.sel.status as ReviewStatus | "all" | null) ?? "pending",
    type: (f.sel.type as AssetType | null) ?? null,
    developerId: f.sel.developer ? Number(f.sel.developer) : null,
    rights: f.sel.rights,
    q: f.q,
    from: f.from,
    to: f.to,
    dir: f.dir,
  };
}
