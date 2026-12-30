import { Where, type FilterSpec, type ParsedFilters } from "@/lib/admin-filters";
import { needsPinSql } from "@/lib/area-pin";

/** Filters for the location-candidate queue: shared by the page and the bulk action so "all matching" means exactly this. */
export const LOC_STATUSES = ["ongoing", "ongoing_extended", "completed", "lapsed", "deregistered", "abeyance", "unknown"] as const;
export const LOC_SPEC = {
  q: true,
  dates: true,
  score: { min: 0, max: 1 },
  selects: { active: ["0"], status: LOC_STATUSES },
  sorts: ["score", "name", "created"],
} satisfies FilterSpec;
export const LOC_SORTS = { score: "c.score", name: "p.name", created: "c.created_at" };

export const LOC_FROM = `location_candidates c JOIN projects p ON p.id = c.project_id
  LEFT JOIN geo_areas di ON di.id = p.district_id LEFT JOIN geo_areas t ON t.id = p.taluka_id`;

/**
 * WHERE for pending candidates matching the filters. `approveAll` adds the bulk-approval safety rules used by the
 * existing high-confidence bulk approve: the project's location is still pending and it has exactly one pending
 * candidate (otherwise the first one approved would silently supersede the others).
 */
export function candidateWhere(f: ParsedFilters, opts: { approveAll?: boolean } = {}): Where {
  const w = new Where("c.status = 'pending'");
  if (f.sel.active !== "0" && !f.sel.status) w.add("p.derived_status IN ('ongoing','ongoing_extended')");
  w.addIf(f.sel.status, "p.derived_status = ?", f.sel.status);
  w.search(["p.name", "di.name", "t.name", "p.pincode", "c.source_ref", "(SELECT GROUP_CONCAT(r.rera_id) FROM rera_registrations r WHERE r.project_id = p.id)"], f.q);
  w.range("c.score", f.min, f.max);
  w.dateRange("c.created_at", f.from, f.to);
  if (opts.approveAll) {
    w.add(needsPinSql());
    w.add("(SELECT COUNT(*) FROM location_candidates c2 WHERE c2.project_id = c.project_id AND c2.status = 'pending') = 1");
  }
  return w;
}

/* ---------- "Unpinned projects" queue (tab=unpinned) ---------- */

/** Projects without coordinates, plus approximate pins (accuracy coarser than 250 m) that the team can refine. */
export const UNPIN_SPEC = {
  q: true,
  selects: { kind: ["unpinned", "approximate"], assessed: ["1", "0"], status: LOC_STATUSES },
  sorts: ["priority", "name", "accuracy"],
  defaultDir: "asc",
} satisfies FilterSpec;

export const UNPIN_FROM = `projects p LEFT JOIN geo_areas di ON di.id = p.district_id LEFT JOIN geo_areas t ON t.id = p.taluka_id`;
/** 1 when the project has a MahaRERA manual assessment (rera_project_details row). */
export const ASSESSED_SQL = "EXISTS (SELECT 1 FROM rera_registrations r JOIN rera_project_details d ON d.rera_id = r.rera_id WHERE r.project_id = p.id)";
export const UNPIN_SORTS = {
  // Assessed MahaRERA projects first, then unpinned before approximate, then by name.
  priority: `${ASSESSED_SQL} DESC, (p.lat IS NULL) DESC, p.name`,
  name: "p.name",
  accuracy: "p.location_accuracy_m",
};

export function unpinnedWhere(f: ParsedFilters): Where {
  const w = new Where("(p.lat IS NULL OR p.location_accuracy_m > 250)");
  w.addIf(f.sel.kind === "unpinned" ? 1 : null, "p.lat IS NULL");
  w.addIf(f.sel.kind === "approximate" ? 1 : null, "p.lat IS NOT NULL AND p.location_accuracy_m > 250");
  w.addIf(f.sel.assessed === "1" ? 1 : null, ASSESSED_SQL);
  w.addIf(f.sel.assessed === "0" ? 1 : null, `NOT ${ASSESSED_SQL}`);
  w.addIf(f.sel.status, "p.derived_status = ?", f.sel.status);
  w.search(["p.name", "di.name", "t.name", "p.pincode", "p.address", "(SELECT GROUP_CONCAT(r.rera_id) FROM rera_registrations r WHERE r.project_id = p.id)"], f.q);
  return w;
}
