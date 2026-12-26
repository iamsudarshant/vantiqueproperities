/** Explore filters: parsed from / serialised to URL search params (shared by client and server). */
import { z } from "zod";

export const STATUS_GROUPS = {
  active: ["ongoing", "ongoing_extended"],
  completed: ["completed"],
  inactive: ["lapsed", "deregistered", "abeyance"],
} as const;
export type StatusGroup = keyof typeof STATUS_GROUPS;

export const PROJECT_TYPES = ["residential", "commercial", "mixed", "plotted", "others"] as const;
export const SORTS = ["relevance", "completion_asc", "completion_desc", "units_desc", "registered_desc", "name_asc"] as const;

const csv = <T extends string>(allowed: readonly T[]) =>
  z
    .string()
    .optional()
    .transform((s) => (s ? s.split(",").map((x) => x.trim()).filter((x): x is T => (allowed as readonly string[]).includes(x)) : []));

const int = (min: number, max: number) =>
  z
    .string()
    .optional()
    .transform((s) => {
      if (!s) return null;
      const n = Number(s);
      return Number.isInteger(n) && n >= min && n <= max ? n : null;
    });

export const filtersSchema = z.object({
  q: z.string().optional().transform((s) => (s ?? "").trim().slice(0, 100)),
  status: csv(Object.keys(STATUS_GROUPS) as StatusGroup[]),
  type: csv(PROJECT_TYPES),
  district: z.string().optional().transform((s) => (s && /^[a-z0-9-]{1,80}$/.test(s) ? s : null)),
  taluka: z.string().optional().transform((s) => (s && /^[a-z0-9-]{1,80}$/.test(s) ? s : null)),
  /** Locality = PIN code area (6 digits, e.g. 400064); optional, after District and Taluka. */
  locality: z.string().optional().transform((s) => (s && /^[1-9]\d{5}$/.test(s.trim()) ? s.trim() : null)),
  /** Village as filed with MahaRERA (rera_project_details.village); optional, after Locality. */
  village: z.string().optional().transform((s) => {
    const v = (s ?? "").replace(/\s+/g, " ").trim();
    return v && /^[\p{L}\p{N} .()'/&-]{1,80}$/u.test(v) ? v : null;
  }),
  zone: z.string().optional().transform((s) => (s && /^[a-z0-9-]{1,80}$/.test(s) ? s : null)),
  developer: z.string().optional().transform((s) => (s && /^[a-z0-9-]{1,140}$/.test(s) ? s : null)),
  from: int(2000, 2100), // possession year from
  to: int(2000, 2100),
  minUnits: int(1, 100000),
  located: z.string().optional().transform((s) => s === "1"),
  sort: z.enum(SORTS).optional().catch(undefined).transform((s) => s ?? "relevance"),
  page: int(1, 10000).transform((n) => n ?? 1),
  /** Map viewport "west,south,east,north" (neighbour pins on small maps). Only valid MMR-sized boxes are kept. */
  bbox: z.string().optional().transform((s) => parseBbox(s)),
  /**
   * Main map viewport "west,south,east,north" ("Search as I move the map"): the list, counts and pins are limited to
   * projects inside it. Up to ~4 degrees (the whole MMR fits).
   */
  view: z.string().optional().transform((s) => parseBbox(s, VIEW_MAX_SPAN)),
});

export type Bbox = [number, number, number, number];
/** Largest viewport accepted for `view` (degrees); the main map's maxBounds are 2.6 x 3.2 degrees. */
export const VIEW_MAX_SPAN = 4;
/** "w,s,e,n" → [w, s, e, n], or null when malformed, inverted, outside India or larger than `maxSpan` degrees. */
export function parseBbox(s: string | null | undefined, maxSpan = 1.5): Bbox | null {
  if (!s) return null;
  const n = s.split(",").map(Number);
  if (n.length !== 4 || n.some((x) => !Number.isFinite(x))) return null;
  const [w, so, e, no] = n;
  if (!(w < e && so < no) || w < 68 || e > 98 || so < 6 || no > 37 || e - w > maxSpan || no - so > maxSpan) return null;
  return [w, so, e, no];
}

/** "w,s,e,n" with 5 decimals (~1 m), the URL form of a box. */
export const bboxToString = (b: Bbox) => b.map((x) => x.toFixed(5)).join(",");

/** True when box `inner` lies completely inside box `outer`. */
export function bboxContains(outer: Bbox, inner: Bbox): boolean {
  return inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];
}

/** A box grown by `ratio` of its size on every side, clamped to `limit` (the map's maxBounds). */
export function padBbox(b: Bbox, ratio: number, limit?: Bbox): Bbox {
  const pw = (b[2] - b[0]) * ratio, ph = (b[3] - b[1]) * ratio;
  const out: Bbox = [b[0] - pw, b[1] - ph, b[2] + pw, b[3] + ph];
  if (!limit) return out;
  return [Math.max(out[0], limit[0]), Math.max(out[1], limit[1]), Math.min(out[2], limit[2]), Math.min(out[3], limit[3])];
}

/** Points inside a box (inclusive edges), e.g. the pins already loaded that fall in the current viewport. */
export function pointsInBbox<T extends { lng: number; lat: number }>(points: T[], b: Bbox): T[] {
  return points.filter((p) => p.lng >= b[0] && p.lng <= b[2] && p.lat >= b[1] && p.lat <= b[3]);
}

/**
 * Two viewports are "the same" for the list when every edge moved less than `tolerance` of the box size: tiny
 * pans (e.g. the map nudging a popup into view) do not refetch the list.
 */
export function sameView(a: Bbox | null, b: Bbox | null, tolerance = 0.02): boolean {
  if (!a || !b) return a === b;
  const w = Math.max(a[2] - a[0], 1e-9), h = Math.max(a[3] - a[1], 1e-9);
  return Math.abs(a[0] - b[0]) / w < tolerance && Math.abs(a[2] - b[2]) / w < tolerance && Math.abs(a[1] - b[1]) / h < tolerance && Math.abs(a[3] - b[3]) / h < tolerance;
}

/**
 * Location cascade (owner request 2026-11-18): District → Taluka → Locality (PIN code area) → Village.
 * Changing a level clears every level below it, so a stale child can never hide all results.
 */
export const LOCATION_LEVELS = ["district", "taluka", "locality", "village"] as const;
export type LocationLevel = (typeof LOCATION_LEVELS)[number];
export function cascadePatch(level: LocationLevel, value: string | null): Partial<Filters> {
  const i = LOCATION_LEVELS.indexOf(level);
  const patch: Partial<Filters> = { [level]: value || null };
  for (const below of LOCATION_LEVELS.slice(i + 1)) (patch as Record<string, null>)[below] = null;
  return patch;
}

export type Filters = z.infer<typeof filtersSchema> & {
  /**
   * Set only by lib/access publicFilters (never parsed from a URL): projects whose own public-access override locks
   * a value that a filter / sort uses; buildWhere excludes them from that predicate and sorts them as unknown.
   */
  lockedIds?: Partial<Record<"units" | "completion" | "type" | "registrationDates" | "pin" | "address", readonly number[]>>;
  /** Set only by publicFilters: text search on name, developer, taluka and district only (street address locked). */
  publicSearch?: boolean;
};

/** Default: every status (owner decision 2026-11-17; was ongoing + extended). */
export function parseFilters(params: URLSearchParams | Record<string, string | string[] | undefined>): Filters {
  const obj: Record<string, string> = {};
  if (params instanceof URLSearchParams) params.forEach((v, k) => (obj[k] = v));
  else for (const [k, v] of Object.entries(params)) if (typeof v === "string") obj[k] = v;
  const f = filtersSchema.parse(obj);
  return f;
}

/** Serialise only non-default values, so URLs stay short and shareable. */
export function filtersToParams(f: Partial<Filters>): URLSearchParams {
  const p = new URLSearchParams();
  if (f.q) p.set("q", f.q);
  if (f.status?.length) p.set("status", f.status.join(","));
  if (f.type?.length) p.set("type", f.type.join(","));
  if (f.district) p.set("district", f.district);
  if (f.taluka) p.set("taluka", f.taluka);
  if (f.locality) p.set("locality", f.locality);
  if (f.village) p.set("village", f.village);
  if (f.zone) p.set("zone", f.zone);
  if (f.developer) p.set("developer", f.developer);
  if (f.from) p.set("from", String(f.from));
  if (f.to) p.set("to", String(f.to));
  if (f.minUnits) p.set("minUnits", String(f.minUnits));
  if (f.located) p.set("located", "1");
  if (f.sort && f.sort !== "relevance") p.set("sort", f.sort);
  if (f.page && f.page > 1) p.set("page", String(f.page));
  if (f.bbox) p.set("bbox", f.bbox.map((x) => x.toFixed(5)).join(","));
  if (f.view) p.set("view", bboxToString(f.view));
  return p;
}

export const STATUS_LABEL: Record<string, string> = {
  ongoing: "Ongoing",
  ongoing_extended: "Ongoing (extended)",
  completed: "Completed",
  lapsed: "Lapsed",
  deregistered: "Deregistered",
  abeyance: "Abeyance",
  unknown: "Unknown",
};

export const TYPE_LABEL: Record<string, string> = {
  residential: "Residential",
  commercial: "Commercial",
  mixed: "Mixed use",
  plotted: "Plotted",
  others: "Others",
};
