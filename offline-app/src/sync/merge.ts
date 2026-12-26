/**
 * Merging the server's change feed (GET /api/offline/changes) with the bundled snapshot. Pure; tests/merge.test.ts.
 */

/** One entry of the change feed. */
export type ChangedProject<R, D> = { id: number; removed: boolean; index?: R | null; detail?: D | null };
/** What is kept per project in IndexedDB: the server's current copy, or a tombstone. */
export type Override<R, D> = { id: number; removed: boolean; index: R | null; detail: D | null };

export type ChangesPage<R, D> = { cursor: number; more: boolean; projects: ChangedProject<R, D>[] };

/** Validates a /changes response enough to trust it (cursor integer ≥ 0, project ids). Throws on garbage. */
export function checkChangesPage<R, D>(v: unknown, after: number): ChangesPage<R, D> {
  const p = v as ChangesPage<R, D> | null;
  if (!p || !Number.isInteger(p.cursor) || p.cursor < 0 || !Array.isArray(p.projects)) throw new Error("The server sent an unexpected change list.");
  if (p.cursor < after) throw new Error("The server's change cursor went backwards.");
  for (const x of p.projects) if (!x || !Number.isInteger(x.id)) throw new Error("The server sent a change without a project id.");
  return { cursor: p.cursor, more: !!p.more && p.projects.length > 0, projects: p.projects };
}

/** Change-feed entries → overrides to store. A changed project without index/detail keeps nothing it lacks. */
export function toOverrides<R, D>(projects: ChangedProject<R, D>[]): Override<R, D>[] {
  const latest = new Map<number, Override<R, D>>();
  for (const x of projects) {
    latest.set(x.id, x.removed ? { id: x.id, removed: true, index: null, detail: null } : { id: x.id, removed: false, index: x.index ?? null, detail: x.detail ?? null });
  }
  return [...latest.values()];
}

/**
 * The project list to show: bundled rows, replaced by server overrides, minus removed projects, plus projects the
 * bundle does not have; then pending location pins on top. Result sorted by id like the bundle.
 */
export function mergeRows<R extends { id: number; lat: number | null; lng: number | null }>(
  bundled: readonly R[],
  overrides: ReadonlyMap<number, { removed: boolean; index: R | null }>,
  locations: ReadonlyMap<number, { lat: number; lng: number }> = new Map(),
): R[] {
  const out: R[] = [];
  const seen = new Set<number>();
  for (const r of bundled) {
    seen.add(r.id);
    const o = overrides.get(r.id);
    if (o?.removed) continue;
    out.push(o?.index ? { ...o.index, id: r.id } : r);
  }
  for (const [id, o] of overrides) if (!seen.has(id) && !o.removed && o.index) out.push({ ...o.index, id });
  out.sort((a, b) => a.id - b.id);
  if (locations.size) {
    for (let i = 0; i < out.length; i++) {
      const loc = locations.get(out[i].id);
      if (loc) out[i] = { ...out[i], lat: loc.lat, lng: loc.lng };
    }
  }
  return out;
}

/** Detail to show: the server override when there is one (null when removed), else the bundled detail. */
export function pickDetail<D>(bundled: D | null | undefined, override: { removed: boolean; detail: D | null } | undefined): D | null {
  if (override?.removed) return null;
  return override?.detail ?? bundled ?? null;
}

/** Retry-After (seconds or an HTTP date) → milliseconds to wait, clamped to 1 s … 1 h; 60 s when absent/unreadable. */
export function retryAfterMs(header: string | null, now = Date.now()): number {
  const clamp = (ms: number) => Math.min(3_600_000, Math.max(1000, ms));
  if (!header) return 60_000;
  const s = header.trim();
  if (/^\d+$/.test(s)) return clamp(Number(s) * 1000);
  const t = Date.parse(s);
  return Number.isNaN(t) ? 60_000 : clamp(t - now);
}

/** Backoff after a failed sync round (network down, server busy): 30 s, 60 s, 120 s … up to 15 min. */
export function backoffMs(failures: number): number {
  if (failures <= 0) return 0;
  return Math.min(15 * 60_000, 30_000 * 2 ** Math.min(failures - 1, 10));
}

/** The next chunk to PUT, or null when everything has been received. */
export function nextChunk(received: number, size: number, chunkBytes: number): { start: number; end: number } | null {
  if (!(chunkBytes > 0)) throw new Error("chunkBytes must be positive");
  if (received >= size) return null;
  const start = Math.max(0, received);
  return { start, end: Math.min(size, start + chunkBytes) };
}
