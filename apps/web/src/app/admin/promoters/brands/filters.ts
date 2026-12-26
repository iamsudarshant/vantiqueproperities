import type { FilterSpec, ParsedFilters } from "@/lib/admin-filters";
import { isRegisteredEntity, type BrandSuggestion } from "@/lib/entities/brands";

export const SUGGESTION_KINDS = ["name_token", "project_brand", "shared_director"] as const;
export const BRAND_SPEC = {
  q: true,
  score: { min: 1, max: 10_000 },
  selects: { kind: SUGGESTION_KINDS, companies: ["1"] },
  sorts: ["members", "name"],
} satisfies FilterSpec;

/**
 * Suggestions matching the filters. `companies=1` keeps only company/LLP members (and only those are linked when
 * confirming under that filter); min/max apply to the member count after that.
 */
export function filterSuggestions(all: BrandSuggestion[], f: ParsedFilters): BrandSuggestion[] {
  const q = f.q.toUpperCase();
  const out: BrandSuggestion[] = [];
  for (const s0 of all) {
    if (f.sel.kind && s0.kind !== f.sel.kind) continue;
    const s = f.sel.companies === "1" ? { ...s0, members: s0.members.filter((m) => isRegisteredEntity(m.legalName)) } : s0;
    if (!s.members.length) continue;
    if (f.min != null && s.members.length < f.min) continue;
    if (f.max != null && s.members.length > f.max) continue;
    if (q && !(s.brandName.toUpperCase().includes(q) || s.token.includes(q) || s.members.some((m) => m.legalName.toUpperCase().includes(q) || String(m.developerId) === q.replace(/^#/, "")))) continue;
    out.push(s);
  }
  const dir = f.dir === "asc" ? 1 : -1;
  return out.sort((a, b) => (f.sort === "name" ? a.brandName.localeCompare(b.brandName) * dir : (a.members.length - b.members.length) * dir || a.id.localeCompare(b.id)));
}
