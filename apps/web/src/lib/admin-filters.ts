/**
 * Admin table filters: parse + validate URL query params (zod), build SQL fragments with `?` placeholders,
 * and rebuild query strings so pagination and bulk actions keep exactly the same filters.
 *
 * Pure module (no DB access) so it is unit-tested; pages call it from the server.
 */
import { z } from "zod";
import { pageParam } from "./paging";

export type FilterSpec = {
  /** Free-text search box (`q`). */
  q?: boolean;
  /** Dropdown filters: param name -> allowed values. Anything else in the URL is ignored. */
  selects?: Record<string, readonly string[]>;
  /** Date range (`from`, `to`, YYYY-MM-DD, inclusive). */
  dates?: boolean;
  /** Score / confidence range (`min`, `max`) clamped to these bounds. */
  score?: { min: number; max: number };
  /** Allowlisted sort keys (`sort`); the first is the default. `dir` is asc|desc. */
  sorts?: readonly string[];
  /** Default sort direction. */
  defaultDir?: "asc" | "desc";
};

export type ParsedFilters = {
  q: string;
  sel: Record<string, string | null>;
  from: string | null;
  to: string | null;
  min: number | null;
  max: number | null;
  sort: string | null;
  dir: "asc" | "desc";
  page: number;
};

type Raw = Record<string, string | string[] | undefined>;

const first = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

export const qSchema = z.string().trim().max(100).transform((s) => s.replace(/\s+/g, " "));
export const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  });
const numSchema = z.coerce.number().finite();

/** Lenient parse: an invalid value is dropped (never a 500), valid ones are typed and clamped. */
export function parseFilters(sp: Raw, spec: FilterSpec): ParsedFilters {
  const q = spec.q ? qSchema.safeParse(first(sp.q) ?? "") : null;
  const sel: Record<string, string | null> = {};
  for (const [name, allowed] of Object.entries(spec.selects ?? {})) {
    const v = first(sp[name]);
    sel[name] = v != null && (allowed as readonly string[]).includes(v) ? v : null;
  }
  let from: string | null = null, to: string | null = null;
  if (spec.dates) {
    const f = dateSchema.safeParse(first(sp.from));
    const t = dateSchema.safeParse(first(sp.to));
    from = f.success ? f.data : null;
    to = t.success ? t.data : null;
    if (from && to && from > to) [from, to] = [to, from];
  }
  let min: number | null = null, max: number | null = null;
  if (spec.score) {
    const clamp = (n: number) => Math.min(spec.score!.max, Math.max(spec.score!.min, n));
    const rawMin = first(sp.min), rawMax = first(sp.max);
    const a = rawMin != null && rawMin !== "" ? numSchema.safeParse(rawMin) : null;
    const b = rawMax != null && rawMax !== "" ? numSchema.safeParse(rawMax) : null;
    min = a?.success ? clamp(a.data) : null;
    max = b?.success ? clamp(b.data) : null;
    if (min != null && max != null && min > max) [min, max] = [max, min];
  }
  const sortRaw = first(sp.sort);
  const sort = spec.sorts?.length ? (sortRaw && spec.sorts.includes(sortRaw) ? sortRaw : spec.sorts[0]) : null;
  const dirRaw = first(sp.dir);
  const dir = dirRaw === "asc" || dirRaw === "desc" ? dirRaw : spec.defaultDir ?? "desc";
  return { q: q?.success ? q.data : "", sel, from, to, min, max, sort, dir, page: pageParam(first(sp.page)) };
}

/** True when any filter (not sort/page) is set. */
export function hasActiveFilters(f: ParsedFilters): boolean {
  return !!f.q || Object.values(f.sel).some((v) => v != null) || !!f.from || !!f.to || f.min != null || f.max != null;
}

/** Escape LIKE wildcards in user text. */
export function likeEscape(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * `(col1 LIKE ? OR col2 LIKE ?)` for a search term. Column expressions are code constants, never user input.
 * Returns null when q is empty.
 */
export function searchClause(cols: readonly string[], q: string): { sql: string; params: string[] } | null {
  if (!q || cols.length === 0) return null;
  const p = `%${likeEscape(q)}%`;
  return { sql: `(${cols.map((c) => `${c} LIKE ?`).join(" OR ")})`, params: cols.map(() => p) };
}

/** Accumulates WHERE parts with their params. */
export class Where {
  parts: string[] = [];
  params: unknown[] = [];
  constructor(base?: string | string[], params: unknown[] = []) {
    if (base) this.parts.push(...(Array.isArray(base) ? base : [base]));
    this.params.push(...params);
  }
  add(sql: string, ...params: unknown[]): this {
    this.parts.push(sql);
    this.params.push(...params);
    return this;
  }
  /** Adds `sql` only when value is not null/empty. */
  addIf(value: unknown, sql: string, ...params: unknown[]): this {
    if (value != null && value !== "") this.add(sql, ...params);
    return this;
  }
  search(cols: readonly string[], q: string): this {
    const s = searchClause(cols, q);
    if (s) this.add(s.sql, ...s.params);
    return this;
  }
  /** Inclusive date range on a DATETIME/DATE column expression. */
  dateRange(col: string, from: string | null, to: string | null): this {
    if (from) this.add(`${col} >= ?`, `${from} 00:00:00`);
    if (to) this.add(`${col} < DATE_ADD(?, INTERVAL 1 DAY)`, to);
    return this;
  }
  range(col: string, min: number | null, max: number | null): this {
    if (min != null) this.add(`${col} >= ?`, min);
    if (max != null) this.add(`${col} <= ?`, max);
    return this;
  }
  get sql(): string {
    return this.parts.length ? this.parts.join(" AND ") : "1=1";
  }
}

/** ORDER BY from an allowlist map (sort key -> column expression). */
export function orderBy(f: ParsedFilters, map: Record<string, string>, tieBreak?: string): string {
  const col = (f.sort && map[f.sort]) || Object.values(map)[0];
  return `${col} ${f.dir === "asc" ? "ASC" : "DESC"}${tieBreak ? `, ${tieBreak}` : ""}`;
}

/** Filters as plain URL params (what TableFilters renders and what bulk actions receive). */
export function filterParams(f: ParsedFilters): Record<string, string> {
  const out: Record<string, string> = {};
  if (f.q) out.q = f.q;
  for (const [k, v] of Object.entries(f.sel)) if (v != null) out[k] = v;
  if (f.from) out.from = f.from;
  if (f.to) out.to = f.to;
  if (f.min != null) out.min = String(f.min);
  if (f.max != null) out.max = String(f.max);
  if (f.sort) {
    out.sort = f.sort;
    out.dir = f.dir;
  }
  return out;
}

/**
 * Query string for a link that keeps the current filters (and any extra fixed params such as a tab),
 * with overrides. page=1 and empty values are omitted.
 */
export function filterHref(path: string, f: ParsedFilters, overrides: Record<string, string | number | null | undefined> = {}, keep: Record<string, string> = {}): string {
  const merged: Record<string, string | number | null | undefined> = { ...keep, ...filterParams(f), page: f.page, ...overrides };
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(merged)) {
    if (v == null || v === "") continue;
    if (k === "page" && Number(v) <= 1) continue;
    p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `${path}?${s}` : path;
}
