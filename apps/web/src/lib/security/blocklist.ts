import { parseCidr, normalizeIp, ipInCidr, type Cidr } from "./ip";

/**
 * IP block / allow list (table ip_blocks). Allow always wins over block. Expiry is checked on every lookup, so an
 * expired block stops applying immediately even before the next reload.
 *
 * Hot path: `blocklistDecision(ip)` is synchronous against an in-memory copy reloaded every 30 s in the background
 * (and immediately after an admin change in this process). The proxy never awaits MySQL; if the table is missing or
 * the database is down, the last good copy (empty at first) is used: fail-open.
 *
 * The copy holds MANUAL rules (allow + block, up to 5,000) and AUTOMATIC blocks (up to 5,000) loaded separately, so a
 * flood of cheap automatic blocks can never push an admin's manual or permanent block out of it. Single addresses are
 * indexed in a Map (O(1) per request); only ranges are scanned.
 */

export type BlockKind = "block" | "allow";
export type BlockEntry = {
  id: number;
  cidr: Cidr;
  kind: BlockKind;
  source: "manual" | "auto";
  /** epoch ms; null = until revoked */
  expiresAt: number | null;
};
export type BlockDecision = { action: "allow" | "block" | "none"; entry?: BlockEntry };

/**
 * Pure lookup: allow entries override block entries; expired entries are ignored. Among blocks a MANUAL one is
 * reported before an automatic one (a manual block applies to signed-in visitors too; gate.ts).
 */
export function evaluateBlocklist(entries: readonly BlockEntry[], ip: string, now = Date.now()): BlockDecision {
  const a = normalizeIp(ip);
  if (!a) return { action: "none" };
  let block: BlockEntry | undefined;
  for (const e of entries) {
    if (e.expiresAt != null && e.expiresAt <= now) continue;
    if (!ipInCidr(a, e.cidr)) continue;
    if (e.kind === "allow") return { action: "allow", entry: e };
    if (!block || (block.source === "auto" && e.source === "manual")) block = e;
  }
  return block ? { action: "block", entry: block } : { action: "none" };
}

/** "2026-11-23 10:00:00" (UTC DATETIME string from mysql2 dateStrings) -> epoch ms. */
export function utcDateTimeToMs(s: string | null): number | null {
  if (!s) return null;
  const t = Date.parse(`${s.replace(" ", "T")}Z`);
  return Number.isFinite(t) ? t : null;
}

export function rowToEntry(r: { id: number; ip_or_cidr: string; kind: string; source: string; expires_at: string | null }): BlockEntry | null {
  const cidr = parseCidr(r.ip_or_cidr);
  if (!cidr || (r.kind !== "block" && r.kind !== "allow")) return null;
  return { id: Number(r.id), cidr, kind: r.kind, source: r.source === "auto" ? "auto" : "manual", expiresAt: utcDateTimeToMs(r.expires_at) };
}

/** Lookup structure: single addresses by their numeric value (any IPv6 spelling matches), ranges in a list. */
export type BlockIndex = { exact: Map<string, BlockEntry[]>; ranges: BlockEntry[] };

const addrKey = (c: Cidr) => `${c.v}:${c.base.toString(16)}`;

export function indexEntries(entries: readonly BlockEntry[]): BlockIndex {
  const exact = new Map<string, BlockEntry[]>();
  const ranges: BlockEntry[] = [];
  for (const e of entries) {
    if (e.cidr.bits === (e.cidr.v === 4 ? 32 : 128)) {
      const k = addrKey(e.cidr);
      const list = exact.get(k);
      if (list) list.push(e);
      else exact.set(k, [e]);
    } else ranges.push(e);
  }
  return { exact, ranges };
}

/** Same result as evaluateBlocklist over every entry, without scanning single-address entries of other addresses. */
export function evaluateIndex(idx: BlockIndex, ip: string, now = Date.now()): BlockDecision {
  const a = normalizeIp(ip);
  if (!a) return { action: "none" };
  const c = parseCidr(a);
  const own = c ? idx.exact.get(addrKey(c)) : undefined;
  return evaluateBlocklist(own ? [...own, ...idx.ranges] : idx.ranges, a, now);
}

type BlocklistCache = { entries: BlockEntry[]; index?: BlockIndex | null; loadedAt: number; loading: Promise<void> | null; ok: boolean };

declare global {
  var __vpBlocklist: BlocklistCache | undefined;
}

const TTL_MS = 30_000;
const MAX_ROWS = 5000;
const REFRESH_TIMEOUT_MS = 5000;

function cache(): BlocklistCache {
  globalThis.__vpBlocklist ??= { entries: [], index: null, loadedAt: 0, loading: null, ok: false };
  return globalThis.__vpBlocklist;
}

/** Reloads active entries from the database. Fails open (keeps the previous copy). */
export async function refreshBlocklist(): Promise<void> {
  const c = cache();
  if (!c.loading) {
    c.loading = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const { query } = await import("../db");
        type Row = { id: number; ip_or_cidr: string; kind: string; source: string; expires_at: string | null };
        const active = "revoked_at IS NULL AND (expires_at IS NULL OR expires_at > UTC_TIMESTAMP())";
        const [manual, auto] = await Promise.race([
          Promise.all([
            query<Row>(
              `SELECT id, ip_or_cidr, kind, source, expires_at FROM ip_blocks
                WHERE ${active} AND source = 'manual' ORDER BY kind = 'allow' DESC, id DESC LIMIT ${MAX_ROWS}`,
            ),
            query<Row>(
              `SELECT id, ip_or_cidr, kind, source, expires_at FROM ip_blocks
                WHERE ${active} AND source = 'auto' ORDER BY id DESC LIMIT ${MAX_ROWS}`,
            ),
          ]),
          // A hung query must not freeze the list: `loading` would never clear and no reload would run again.
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("ip_blocks reload timed out")), REFRESH_TIMEOUT_MS);
          }),
        ]);
        c.entries = [...manual, ...auto].map(rowToEntry).filter((e): e is BlockEntry => !!e);
        c.index = null;
        c.ok = true;
      } catch (e) {
        if (c.ok || c.loadedAt === 0) console.warn(`[security] block list reload failed, keeping the previous copy: ${(e as Error)?.message ?? e}`);
        c.ok = false; // keep the previous entries
      } finally {
        clearTimeout(timer);
        c.loadedAt = Date.now();
        c.loading = null;
      }
    })();
  }
  await c.loading;
}

/** Synchronous decision for the hot path; starts a background reload when the copy is older than 30 s. */
export function blocklistDecision(ip: string): BlockDecision {
  const c = cache();
  if (Date.now() - c.loadedAt > TTL_MS && !c.loading) void refreshBlocklist();
  c.index ??= indexEntries(c.entries);
  return evaluateIndex(c.index, ip);
}

/** Makes a new entry effective in this process at once (the DB row is the source of truth on the next reload). */
export function addLocalEntry(e: BlockEntry): void {
  const c = cache();
  c.entries = [e, ...c.entries.filter((x) => x.id !== e.id)];
  c.index = null;
}

/** Removes a revoked entry from this process's copy at once. */
export function removeLocalEntry(id: number): void {
  const c = cache();
  c.entries = c.entries.filter((x) => x.id !== id);
  c.index = null;
}

/** Active automatic blocks in this process's copy that fall inside `network` (per-network cap, enforce.ts). */
export function activeAutoBlocksIn(network: Cidr, now = Date.now()): number {
  let n = 0;
  for (const e of cache().entries) {
    if (e.source !== "auto" || e.kind !== "block" || (e.expiresAt != null && e.expiresAt <= now)) continue;
    if (e.cidr.v === network.v && e.cidr.bits >= network.bits && ipInCidr(e.cidr.text.split("/")[0], network)) n++;
  }
  return n;
}

/** Forces a reload on the next lookup (after an admin change). */
export function invalidateBlocklist(): void {
  cache().loadedAt = 0;
}

export function blocklistStats(): { entries: number; loadedAt: number; ok: boolean } {
  const c = cache();
  return { entries: c.entries.length, loadedAt: c.loadedAt, ok: c.ok };
}
