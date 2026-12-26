import { createHash } from "node:crypto";
import { evaluateBlocklist, rowToEntry, utcDateTimeToMs, type BlockEntry } from "./blocklist";
import { sanitizeLogString } from "./events";
import { ipPrefix } from "./ip";
import type { ActivitySnapshot } from "./risk";

/**
 * Block incidents (table security_block_incidents, migration 036). One row per automatic block: what the address
 * did (paths with counts, user agents, request count and window), why it was blocked (rule, reasons, risk score),
 * and the block itself (start, expiry, repeat number). Rows are never deleted by the app; an unblock is recorded on
 * the ip_blocks row (revoked_at/revoked_by). Admin → Security groups them per offender (groupOffenders below).
 *
 * The raw IP is stored here, as in ip_blocks, because an admin must be able to act on it; security_events keeps
 * only a keyed hash. Country comes only from a trusted edge header (CF-IPCountry / X-Vercel-IP-Country), never
 * from a geo lookup.
 */

/** Stable fingerprint of a User-Agent family: lower-cased, version numbers collapsed, sha256, 16 hex chars. */
export function uaFingerprint(ua: string | null | undefined): string {
  const norm = String(ua ?? "")
    .toLowerCase()
    .replace(/\d+([._]\d+)*/g, "#")
    .replace(/\s+/g, " ")
    .trim();
  return createHash("sha256").update(norm || "(none)").digest("hex").slice(0, 16);
}

const toUtc = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

export type IncidentInput = {
  ip: string;
  ipHash: string | null;
  ipSource: string | null;
  activity: ActivitySnapshot;
  rule: string;
  reasons: string[];
  score: number;
  minutes: number;
  repeat: number;
  blockId: number | null;
  now?: number;
};

/** Column values for one incident row (pure; exported for tests). */
export function incidentValues(i: IncidentInput) {
  const now = i.now ?? Date.now();
  const a = i.activity;
  const topUa = a.userAgents.find((u) => u.ua !== "(other user-agents)")?.ua ?? null;
  const first = a.requests ? a.firstSeen : now;
  const last = a.requests ? a.lastSeen : now;
  return {
    block_id: i.blockId,
    ip: i.ip,
    ip_hash: i.ipHash,
    network: ipPrefix(i.ip),
    ua_fingerprint: uaFingerprint(topUa === "(none)" ? null : topUa),
    user_agents_json: JSON.stringify(a.userAgents.slice(0, 13).map((u) => ({ ua: sanitizeLogString(u.ua, 300), count: u.count }))),
    paths_json: JSON.stringify(a.paths.slice(0, 41).map((p) => ({ path: sanitizeLogString(p.path, 200), count: p.count }))),
    request_count: Math.max(0, Math.floor(a.requests)),
    window_seconds: Math.max(0, Math.round((last - first) / 1000)),
    rule: sanitizeLogString(i.rule, 80),
    reasons_json: JSON.stringify(i.reasons.slice(0, 12).map((r) => sanitizeLogString(r, 120))),
    risk_score: Math.max(0, Math.min(65535, Math.round(i.score))),
    first_seen_at: toUtc(first),
    last_seen_at: toUtc(last),
    blocked_at: toUtc(now),
    expires_at: toUtc(now + i.minutes * 60_000),
    repeat_number: Math.max(1, Math.floor(i.repeat)),
    country: a.country && /^[A-Z0-9]{2}$/.test(a.country) ? a.country : null,
    ip_source: i.ipSource ? sanitizeLogString(i.ipSource, 20) : null,
  };
}

/** Writes one incident row. Throws on failure (the caller logs it; the block itself stands). */
export async function insertIncident(i: IncidentInput): Promise<number> {
  const { execute } = await import("../db");
  const v = incidentValues(i);
  const cols = Object.keys(v);
  const res = await execute(
    `INSERT INTO security_block_incidents (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
    Object.values(v),
  );
  return Number(res.insertId);
}

/**
 * Earlier blocks of `ip` (all time): its own incidents plus those whose block covered `target` (the IPv6 /64 an
 * automatic block is written for, so a client rotating addresses inside it counts as one repeat offender).
 * Shared-address records (not blocks) are not counted. Falls back to automatic ip_blocks rows before migration 036.
 */
export async function priorIncidentCount(ip: string, target: string = ip): Promise<number> {
  const { query } = await import("../db");
  try {
    const [r] = await query<{ n: number }>(
      `SELECT COUNT(*) n FROM security_block_incidents
        WHERE (ip = ? OR block_id IN (SELECT id FROM ip_blocks WHERE source = 'auto' AND ip_or_cidr = ?)) AND (rule IS NULL OR rule <> ?)`,
      [ip, target, SHARED_ADDRESS_RULE],
    );
    return Number(r?.n ?? 0);
  } catch {
    const [r] = await query<{ n: number }>("SELECT COUNT(*) n FROM ip_blocks WHERE source = 'auto' AND ip_or_cidr IN (?, ?)", [ip, target]);
    return Number(r?.n ?? 0);
  }
}

/* ---------- Shared addresses (carrier-grade NAT) ---------- */

/**
 * Indian mobile carriers put many subscribers behind one carrier-grade NAT address. When an address shows at least
 * this many distinct User-Agent families in its recent activity it is treated as SHARED: it is not blocked (one
 * abusive device would lock out everyone on it); the per-address rate limits still apply, and an incident with
 * rule SHARED_ADDRESS_RULE (no block) is recorded for Admin -> Security.
 */
export const SHARED_UA_THRESHOLD = 6;
export const SHARED_ADDRESS_RULE = "shared address (rate-limited, not blocked)";

/** Distinct User-Agent families (uaFingerprint) in an activity snapshot; the overflow bucket counts as one more. */
export function distinctUaFamilies(userAgents: readonly { ua: string }[]): number {
  const fps = new Set<string>();
  let overflow = 0;
  for (const u of userAgents) {
    if (u.ua === "(other user-agents)") overflow = 1;
    else fps.add(uaFingerprint(u.ua === "(none)" ? null : u.ua));
  }
  return fps.size + overflow;
}

export const isSharedActivity = (a: Pick<ActivitySnapshot, "userAgents">) => distinctUaFamilies(a.userAgents) >= SHARED_UA_THRESHOLD;

/* ---------- Grouping for Admin → Security (pure, unit-tested) ---------- */

export type IncidentRow = {
  id: number;
  block_id: number | null;
  ip: string;
  network: string | null;
  ua_fingerprint: string | null;
  user_agents_json: string | null;
  paths_json: string | null;
  request_count: number;
  window_seconds: number;
  rule: string | null;
  reasons_json: string | null;
  risk_score: number;
  first_seen_at: string | null;
  last_seen_at: string | null;
  blocked_at: string;
  expires_at: string | null;
  repeat_number: number;
  country: string | null;
  ip_source: string | null;
  /** From the linked ip_blocks row. */
  block_revoked_at: string | null;
  revoked_by_label: string | null;
};

export type ActiveRuleRow = { id: number; ip_or_cidr: string; kind: string; source: string; expires_at: string | null };

export type OffenderStatus = "blocked" | "blocked_permanently" | "allowlisted" | "not_blocked";

export type Offender = {
  ip: string;
  network: string | null;
  totalBlocks: number;
  status: OffenderStatus;
  /** Minutes left on the current block (null when not blocked or permanent). */
  remainingMinutes: number | null;
  /** Active ip_blocks id that applies now (exact address or a range), if any. */
  activeRuleId: number | null;
  activeRuleSource: "manual" | "auto" | null;
  lastOffenceAt: string;
  firstOffenceAt: string;
  maxScore: number;
  totalRequests: number;
  uaFingerprints: string[];
  userAgents: string[];
  countries: string[];
  rules: string[];
  /** Other offender addresses in the same /24 (/48) network. */
  networkPeers: number;
  /** Other offender addresses sharing a User-Agent fingerprint. */
  uaPeers: number;
  /** Most distinct User-Agent families seen in one incident of this address. */
  distinctUserAgents: number;
  /** Likely a shared (carrier-NAT) address: many User-Agent families, or a shared-address record exists. */
  sharedAddress: boolean;
  /** Newest first. */
  incidents: IncidentRow[];
};

export function parseJsonList<T>(s: string | null): T[] {
  if (!s) return [];
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

/**
 * One offender per IP address from incident rows, with its current status from the active block/allow rules
 * (allow wins; an active block without expiry is permanent). Sorted: currently blocked first, then latest offence.
 */
export function groupOffenders(incidents: readonly IncidentRow[], activeRules: readonly ActiveRuleRow[], now = Date.now()): Offender[] {
  const entries = activeRules.map(rowToEntry).filter((e): e is BlockEntry => !!e);
  const byIp = new Map<string, IncidentRow[]>();
  for (const r of incidents) {
    const list = byIp.get(r.ip);
    if (list) list.push(r);
    else byIp.set(r.ip, [r]);
  }
  const out: Offender[] = [];
  for (const [ip, rows] of byIp) {
    rows.sort((a, b) => (a.blocked_at < b.blocked_at ? 1 : a.blocked_at > b.blocked_at ? -1 : b.id - a.id));
    const d = evaluateBlocklist(entries, ip, now);
    let status: OffenderStatus = "not_blocked";
    let remainingMinutes: number | null = null;
    if (d.action === "allow") status = "allowlisted";
    else if (d.action === "block" && d.entry) {
      if (d.entry.expiresAt == null) status = "blocked_permanently";
      else {
        status = "blocked";
        remainingMinutes = Math.max(1, Math.ceil((d.entry.expiresAt - now) / 60_000));
      }
    }
    const uniq = <T,>(xs: (T | null | undefined)[]) => [...new Set(xs.filter((x): x is T => x != null && x !== ""))];
    out.push({
      ip,
      network: rows[0].network ?? ipPrefix(ip),
      totalBlocks: rows.filter((r) => r.rule !== SHARED_ADDRESS_RULE).length,
      status,
      remainingMinutes,
      activeRuleId: d.action !== "none" && d.entry ? d.entry.id : null,
      activeRuleSource: d.action === "block" && d.entry ? d.entry.source : null,
      lastOffenceAt: rows[0].blocked_at,
      firstOffenceAt: rows[rows.length - 1].blocked_at,
      maxScore: Math.max(...rows.map((r) => Number(r.risk_score) || 0)),
      totalRequests: rows.reduce((n, r) => n + (Number(r.request_count) || 0), 0),
      uaFingerprints: uniq(rows.map((r) => r.ua_fingerprint)),
      userAgents: uniq(rows.flatMap((r) => parseJsonList<{ ua: string }>(r.user_agents_json).map((u) => u.ua))).slice(0, 8),
      countries: uniq(rows.map((r) => r.country)),
      rules: uniq(rows.map((r) => r.rule)),
      networkPeers: 0,
      uaPeers: 0,
      distinctUserAgents: Math.max(0, ...rows.map((r) => distinctUaFamilies(parseJsonList<{ ua: string }>(r.user_agents_json)))),
      sharedAddress: rows.some((r) => r.rule === SHARED_ADDRESS_RULE || distinctUaFamilies(parseJsonList<{ ua: string }>(r.user_agents_json)) >= SHARED_UA_THRESHOLD),
      incidents: rows,
    });
  }
  // Peers: other offenders in the same network / with a shared UA fingerprint.
  const netCount = new Map<string, number>();
  const fpIps = new Map<string, Set<string>>();
  for (const o of out) {
    if (o.network) netCount.set(o.network, (netCount.get(o.network) ?? 0) + 1);
    for (const fp of o.uaFingerprints) {
      const s = fpIps.get(fp) ?? new Set<string>();
      s.add(o.ip);
      fpIps.set(fp, s);
    }
  }
  for (const o of out) {
    o.networkPeers = o.network ? (netCount.get(o.network) ?? 1) - 1 : 0;
    const peers = new Set<string>();
    for (const fp of o.uaFingerprints) for (const ip of fpIps.get(fp) ?? []) if (ip !== o.ip) peers.add(ip);
    o.uaPeers = peers.size;
  }
  const blockedRank = (s: OffenderStatus) => (s === "blocked" || s === "blocked_permanently" ? 0 : 1);
  out.sort((a, b) => blockedRank(a.status) - blockedRank(b.status) || (a.lastOffenceAt < b.lastOffenceAt ? 1 : a.lastOffenceAt > b.lastOffenceAt ? -1 : 0));
  return out;
}

export type OffenderGroup = {
  key: string;
  label: string;
  offenders: Offender[];
  totalBlocks: number;
  blockedNow: number;
  lastOffenceAt: string;
};

/** Groups offenders by network (/24 or /48) or by User-Agent fingerprint (an IP can sit in several UA groups). */
export function groupOffendersBy(offenders: readonly Offender[], by: "network" | "ua"): OffenderGroup[] {
  const groups = new Map<string, Offender[]>();
  for (const o of offenders) {
    const keys = by === "network" ? [o.network ?? o.ip] : o.uaFingerprints.length ? o.uaFingerprints : ["(none)"];
    for (const k of keys) {
      const g = groups.get(k);
      if (g) g.push(o);
      else groups.set(k, [o]);
    }
  }
  const out: OffenderGroup[] = [];
  for (const [key, list] of groups) {
    const label =
      by === "network"
        ? key
        : (list[0].incidents.flatMap((r) => (r.ua_fingerprint === key ? parseJsonList<{ ua: string }>(r.user_agents_json).map((u) => u.ua) : []))[0] ?? key);
    out.push({
      key,
      label,
      offenders: list,
      totalBlocks: list.reduce((n, o) => n + o.totalBlocks, 0),
      blockedNow: list.filter((o) => o.status === "blocked" || o.status === "blocked_permanently").length,
      lastOffenceAt: list.reduce((m, o) => (o.lastOffenceAt > m ? o.lastOffenceAt : m), ""),
    });
  }
  out.sort((a, b) => b.offenders.length - a.offenders.length || b.totalBlocks - a.totalBlocks || (a.lastOffenceAt < b.lastOffenceAt ? 1 : -1));
  return out;
}

/** "2026-11-24 10:00:00" UTC → epoch ms (re-exported for the page). */
export const incidentTimeMs = utcDateTimeToMs;
