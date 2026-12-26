/**
 * Developer & project directory: pure helpers (no DB access), shared by lib/directory.ts and unit-tested.
 *
 * "Known for" picks a developer's flagship projects from real registry signals only (never popularity guesses):
 *   1. registered units (largest first; phases/towers of one project are added together),
 *   2. then the latest MahaRERA registration date (most recent first),
 *   3. then the name.
 */
import { z } from "zod";
import { PRIORITY_AREAS } from "./area-rank";
import { STATUS_GROUPS } from "./filters";

export type KnownForRow = { id: number; slug: string; name: string; units: number | null; lastReg: string | null };
export type KnownFor = { slug: string; name: string; units: number | null; phases: number };

/**
 * Base name of a project, without the phase / tower / wing / building suffix that MahaRERA uses to register one
 * development in parts: "Godrej Avenue Eleven - Tower A" and "GODREJ AVENUE ELEVEN PHASE 2" → "GODREJ AVENUE ELEVEN".
 */
export function baseProjectName(name: string): string {
  // The part before the first comma names the development ("Wise City, South Block Phase I" → "WISE CITY").
  const head = name.split(",")[0];
  let s = (head.trim().length >= 3 ? head : name).toUpperCase().replace(/\s+/g, " ").trim();
  const SUFFIX =
    /(?:\s*[-–,:(]\s*|\s+)(?:PHASE|PH\.?|TOWER|TOWERS|WING|WINGS|BLDG\.?|BUILDING|BLOCK|PLOT|PART|STAGE|SECTOR|CLUSTER|T)\s*[-.:#]?\s*(?:NO\.?\s*)?[A-Z0-9IVX]{0,4}[)\s]*(?:(?:AND|&|,|\/)\s*[A-Z0-9IVX]{1,4}[)\s]*)*$/;
  for (let i = 0; i < 3; i++) {
    const next = s.replace(SUFFIX, "").replace(/[\s\-–,:(]+$/, "").trim();
    if (next === s || next.length < 3) break;
    s = next;
  }
  // A trailing lone number or roman numeral is a phase too ("MARATHON FUTUREX 2").
  const t = s.replace(/\s+(?:\d{1,2}|I{1,3}|IV|V|VI{0,3}|[A-D])$/, "").trim();
  return t.length >= 3 ? t : s;
}

/** Up to `n` flagship projects (distinct developments), by registered units, then most recent registration. */
export function pickKnownFor(rows: KnownForRow[], n = 3): KnownFor[] {
  const groups = new Map<string, { best: KnownForRow; units: number | null; lastReg: string | null; phases: number }>();
  // Shorter base names first, so "WISE CITY RZ8" joins an existing "WISE CITY" (multi-word prefixes only).
  const keyed = rows.map((r) => ({ r, base: baseProjectName(r.name) })).sort((a, b) => a.base.length - b.base.length || a.r.id - b.r.id);
  for (const { r, base } of keyed) {
    const key = [...groups.keys()].find((k) => k.includes(" ") && base.startsWith(`${k} `)) ?? base;
    const g = groups.get(key);
    if (!g) {
      groups.set(key, { best: r, units: r.units, lastReg: r.lastReg, phases: 1 });
      continue;
    }
    g.phases++;
    if (r.units != null) g.units = (g.units ?? 0) + r.units;
    if (r.lastReg && (!g.lastReg || r.lastReg > g.lastReg)) g.lastReg = r.lastReg;
    // The card links to the largest phase (then the latest one).
    if ((r.units ?? -1) > (g.best.units ?? -1) || ((r.units ?? -1) === (g.best.units ?? -1) && (r.lastReg ?? "") > (g.best.lastReg ?? ""))) g.best = r;
  }
  return [...groups.values()]
    .sort(
      (a, b) =>
        (b.units ?? -1) - (a.units ?? -1) ||
        (b.lastReg ?? "").localeCompare(a.lastReg ?? "") ||
        a.best.name.localeCompare(b.best.name),
    )
    .slice(0, n)
    .map((g) => ({ slug: g.best.slug, name: g.best.name, units: g.units, phases: g.phases }));
}

/** Name used for A–Z and sorting: legal prefixes ("M/S", "MESSRS", "THE") removed, upper-cased. */
export function directorySortName(name: string): string {
  return name.replace(/^\s*(?:m\/s\.?|messrs\.?|the)\s+/i, "").trim().toUpperCase();
}

/* ---------- URL params ---------- */

export const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
export const AREA_KEYS = PRIORITY_AREAS.map((a) => a.key);
export const STATUS_KEYS = Object.keys(STATUS_GROUPS) as Array<keyof typeof STATUS_GROUPS>;

const str = z.union([z.string(), z.array(z.string())]).optional().transform((v) => (Array.isArray(v) ? v[0] : v) ?? "");
const page = str.transform((s) => {
  const n = Math.floor(Number(s));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 10_000) : 1;
});
const query = str.transform((s) => s.replace(/\s+/g, " ").trim().slice(0, 80));
const area = str.transform((s) => (AREA_KEYS.includes(s) ? s : null));

export const developerDirectorySchema = z.object({
  q: query,
  letter: str.transform((s) => {
    const u = s.toUpperCase();
    return LETTERS.includes(u) || u === "#" ? u : null;
  }),
  area,
  page,
});
export type DeveloperDirectoryParams = z.infer<typeof developerDirectorySchema>;

export const projectIndexSchema = z.object({
  q: query,
  area,
  status: str.transform((s) => ((STATUS_KEYS as string[]).includes(s) ? (s as keyof typeof STATUS_GROUPS) : null)),
  district: str.transform((s) => (/^[a-z0-9-]{1,80}$/.test(s) ? s : null)),
  page,
});
export type ProjectIndexParams = z.infer<typeof projectIndexSchema>;

/** Rank (1–6) of a priority-area key, as stored in projects.area_rank. */
export const areaRankOfKey = (key: string | null) => PRIORITY_AREAS.find((a) => a.key === key)?.rank ?? null;

/** `%term%` for LIKE, with LIKE wildcards in user input escaped. */
export const likeTerm = (s: string) => `%${s.replace(/[%_\\]/g, "\\$&")}%`;

/** Query-string for directory links (empty values dropped, page 1 dropped). */
export function directoryHref(base: string, params: Record<string, string | number | null | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v == null || v === "" || (k === "page" && Number(v) === 1)) continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `${base}?${s}` : base;
}
