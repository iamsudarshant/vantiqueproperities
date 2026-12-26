import "server-only";
import { writeAudit } from "../audit";
import { execute, query } from "../db";
import { addLocalEntry, blocklistStats, invalidateBlocklist, removeLocalEntry, utcDateTimeToMs } from "./blocklist";
import { CATEGORIES, eventQueueStats, flushSecurityEvents, hashIp, logSecurityEvent, SEVERITIES, type SecurityCategory, type SecuritySeverity } from "./events";
import { groupOffenders, type ActiveRuleRow, type IncidentRow, type Offender } from "./incidents";
import { ipInCidr, isLoopback, normalizeIp, parseCidr, UNKNOWN_IP } from "./ip";
import { clearSignals, trackedIpCount } from "./risk";
import { invalidateSecuritySettings, loadSecuritySettings, SETTING_SPECS, validateSetting, type SecuritySettings } from "./settings";

/**
 * Data and actions behind /admin/security (admin only; the page and every action check requireRole/assertRole
 * themselves). Every change writes audit_log (security.block / security.allow / security.unblock /
 * security.settings, and security.offender_* for the grouped "Blocked visitors" actions) with before/after and the
 * administrator, plus a security event.
 */

/* ---------- Validation (pure, unit-tested) ---------- */

export const BLOCK_DURATIONS = [
  { minutes: 60, label: "1 hour" },
  { minutes: 24 * 60, label: "24 hours" },
  { minutes: 7 * 24 * 60, label: "7 days" },
  { minutes: 30 * 24 * 60, label: "30 days" },
  { minutes: 0, label: "Until removed" },
] as const;

export type IpRuleInput = { ipOrCidr: string; kind: "block" | "allow"; minutes: number; reason: string };
export type ValidatedRule = { cidrText: string; single: boolean; kind: "block" | "allow"; minutes: number; reason: string };

/**
 * Server-side checks for a manual rule:
 *  - a valid IPv4/IPv6 address or CIDR, no broader than /16 (IPv4) or /32 (IPv6), so one typo cannot block a
 *    whole carrier;
 *  - a reason of 5–500 characters;
 *  - a block must not cover the acting admin's own address (no self lock-out) or a loopback address (the server's
 *    own health checks and local access).
 */
export function validateIpRule(input: IpRuleInput, actorIp: string): { ok: true; rule: ValidatedRule } | { ok: false; error: string } {
  const raw = String(input.ipOrCidr ?? "").trim();
  const cidr = parseCidr(raw);
  if (!cidr) return { ok: false, error: "Enter a valid IPv4 or IPv6 address, or a CIDR range such as 203.0.113.0/24." };
  const minBits = cidr.v === 4 ? 16 : 32;
  if (cidr.bits < minBits) return { ok: false, error: `That range is too broad. Use /${minBits} or narrower.` };
  const reason = String(input.reason ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (reason.length < 5) return { ok: false, error: "Give a reason (at least 5 characters). It is shown in the audit log." };
  if (reason.length > 500) return { ok: false, error: "Keep the reason under 500 characters." };
  if (input.kind !== "block" && input.kind !== "allow") return { ok: false, error: "Choose block or allow." };
  const minutes = Number(input.minutes);
  if (!BLOCK_DURATIONS.some((d) => d.minutes === minutes)) return { ok: false, error: "Choose a duration from the list." };
  if (input.kind === "block") {
    if (actorIp && actorIp !== UNKNOWN_IP && ipInCidr(actorIp, cidr)) {
      return { ok: false, error: "This block would cover your own current IP address, so it was refused." };
    }
    if (isLoopback(cidr.text.split("/")[0]) || ipInCidr("127.0.0.1", cidr) || ipInCidr("::1", cidr)) {
      return { ok: false, error: "Loopback addresses (127.0.0.0/8, ::1) cannot be blocked: the server and its health checks use them." };
    }
  }
  return { ok: true, rule: { cidrText: cidr.text, single: !raw.includes("/") || cidr.bits === (cidr.v === 4 ? 32 : 128), kind: input.kind, minutes, reason } };
}

/** Validates a settings form. Returns the changed keys only. */
export function validateSettingsForm(values: Record<string, unknown>, current: Record<string, number>): { ok: true; changes: Record<string, number> } | { ok: false; error: string } {
  const changes: Record<string, number> = {};
  for (const spec of SETTING_SPECS) {
    if (!(spec.key in values)) continue;
    const n = validateSetting(spec.key, values[spec.key]);
    if (n == null) return { ok: false, error: `${spec.label}: enter a whole number from ${spec.min} to ${spec.max}.` };
    if (current[spec.key] !== n) changes[spec.key] = n;
  }
  return { ok: true, changes };
}

/* ---------- Actions ---------- */

export async function addIpRule(actorId: number, input: IpRuleInput, actorIp: string): Promise<{ ok: boolean; message: string }> {
  const v = validateIpRule(input, actorIp);
  if (!v.ok) return { ok: false, message: v.error };
  const r = v.rule;
  const res = await execute(
    `INSERT INTO ip_blocks (ip_or_cidr, ip_hash, kind, reason, source, created_by, expires_at)
     VALUES (?, ?, ?, ?, 'manual', ?, IF(? = 0, NULL, UTC_TIMESTAMP() + INTERVAL ? MINUTE))`,
    [r.cidrText, r.single ? hashIp(r.cidrText) : null, r.kind, r.reason, actorId, r.minutes, r.minutes],
  );
  const id = Number(res.insertId);
  const cidr = parseCidr(r.cidrText);
  if (cidr) addLocalEntry({ id, cidr, kind: r.kind, source: "manual", expiresAt: r.minutes ? Date.now() + r.minutes * 60_000 : null });
  invalidateBlocklist();
  const action = r.kind === "allow" ? "security.allow" : "security.block";
  await writeAudit(null, actorId, action, "ip_block", id, { after: { ip_or_cidr: r.cidrText, kind: r.kind, minutes: r.minutes || null, reason: r.reason } });
  logSecurityEvent({ category: "admin", severity: "medium", event: action, userId: actorId, ip: actorIp, always: true, detail: { block_id: id, kind: r.kind, minutes: r.minutes || null } });
  return { ok: true, message: r.kind === "allow" ? `Allowlisted ${r.cidrText}.` : `Blocked ${r.cidrText}.` };
}

export async function revokeIpRule(actorId: number, id: number, reasonRaw: string, actorIp: string): Promise<{ ok: boolean; message: string }> {
  const reason = String(reasonRaw ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (reason.length < 5) return { ok: false, message: "Give a reason (at least 5 characters)." };
  if (reason.length > 500) return { ok: false, message: "Keep the reason under 500 characters." };
  const [before] = await query<{ id: number; ip_or_cidr: string; kind: string; source: string; reason: string; expires_at: string | null }>(
    "SELECT id, ip_or_cidr, kind, source, reason, expires_at FROM ip_blocks WHERE id = ? AND revoked_at IS NULL",
    [id],
  );
  if (!before) return { ok: false, message: "That entry is no longer active." };
  const res = await execute("UPDATE ip_blocks SET revoked_at = UTC_TIMESTAMP(), revoked_by = ? WHERE id = ? AND revoked_at IS NULL", [actorId, id]);
  if (res.affectedRows !== 1) return { ok: false, message: "That entry is no longer active." };
  invalidateBlocklist();
  removeLocalEntry(id); // effective in this process at once; the reload confirms
  await writeAudit(null, actorId, "security.unblock", "ip_block", id, { before, after: { revoked: true, reason } });
  logSecurityEvent({ category: "admin", severity: "medium", event: "security.unblock", userId: actorId, ip: actorIp, always: true, detail: { block_id: id, kind: before.kind } });
  return { ok: true, message: `${before.kind === "allow" ? "Removed allowlist entry" : "Unblocked"} ${before.ip_or_cidr}.` };
}

export async function currentSettingValues(): Promise<Record<string, number>> {
  let rows: { k: string; v: string }[] = [];
  try {
    rows = await query<{ k: string; v: string }>("SELECT k, v FROM security_settings");
  } catch {
    rows = [];
  }
  const out: Record<string, number> = {};
  for (const s of SETTING_SPECS) out[s.key] = s.def;
  for (const r of rows) {
    const n = validateSetting(r.k, r.v);
    if (n != null) out[r.k] = n;
  }
  return out;
}

export async function updateSettings(actorId: number, values: Record<string, unknown>, actorIp: string): Promise<{ ok: boolean; message: string }> {
  const current = await currentSettingValues();
  const v = validateSettingsForm(values, current);
  if (!v.ok) return { ok: false, message: v.error };
  const keys = Object.keys(v.changes);
  if (!keys.length) return { ok: true, message: "No changes." };
  for (const k of keys) {
    await execute(
      "INSERT INTO security_settings (k, v, updated_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE v = VALUES(v), updated_by = VALUES(updated_by)",
      [k, String(v.changes[k]), actorId],
    );
  }
  invalidateSecuritySettings();
  await loadSecuritySettings();
  const before = Object.fromEntries(keys.map((k) => [k, current[k]]));
  await writeAudit(null, actorId, "security.settings", "security_settings", "global", { before, after: v.changes });
  logSecurityEvent({ category: "admin", severity: "medium", event: "security.settings", userId: actorId, ip: actorIp, always: true, detail: { changed: keys } });
  return { ok: true, message: `Saved ${keys.length} setting(s).` };
}

/* ---------- Read models ---------- */

export type IpRuleRow = {
  id: number; ip_or_cidr: string; kind: "block" | "allow"; reason: string; source: "manual" | "auto"; rule: string | null;
  created_at: string; expires_at: string | null; revoked_at: string | null; created_by_label: string | null; revoked_by_label: string | null;
};

export async function listIpRules(scope: "active" | "history", limit = 200): Promise<IpRuleRow[]> {
  const where =
    scope === "active"
      ? "b.revoked_at IS NULL AND (b.expires_at IS NULL OR b.expires_at > UTC_TIMESTAMP())"
      : "(b.revoked_at IS NOT NULL OR (b.expires_at IS NOT NULL AND b.expires_at <= UTC_TIMESTAMP()))";
  return query<IpRuleRow>(
    `SELECT b.id, b.ip_or_cidr, b.kind, b.reason, b.source, b.rule, b.created_at, b.expires_at, b.revoked_at,
            COALESCE(cu.email, cu.phone) created_by_label, COALESCE(ru.email, ru.phone) revoked_by_label
       FROM ip_blocks b
       LEFT JOIN users cu ON cu.id = b.created_by
       LEFT JOIN users ru ON ru.id = b.revoked_by
      WHERE ${where}
      ORDER BY b.id DESC LIMIT ?`,
    [Math.min(500, Math.max(1, limit))],
  );
}

export type EventFilters = { category?: string | null; severity?: string | null; ip?: string | null; q?: string | null; page?: number };
export type EventRow = {
  id: number; created_at: string; category: SecurityCategory; severity: SecuritySeverity; event: string; ip_hash: string | null;
  ip_prefix: string | null; user_id: number | null; user_label: string | null; route: string | null; ua: string | null; detail_json: string | null;
};
export const EVENTS_PER_PAGE = 50;

/** Events, newest first. `ip` is matched by its keyed hash (raw IPs are never stored). */
export async function listEvents(f: EventFilters): Promise<{ rows: EventRow[]; total: number }> {
  const conds: string[] = ["e.created_at > UTC_TIMESTAMP() - INTERVAL 90 DAY"];
  const params: unknown[] = [];
  if (f.category && (CATEGORIES as readonly string[]).includes(f.category)) {
    conds.push("e.category = ?");
    params.push(f.category);
  }
  if (f.severity && (SEVERITIES as readonly string[]).includes(f.severity)) {
    conds.push("e.severity = ?");
    params.push(f.severity);
  }
  if (f.ip) {
    const h = hashIp(f.ip);
    conds.push("e.ip_hash = ?");
    params.push(h ?? "-");
  }
  if (f.q) {
    conds.push("(e.event LIKE ? OR e.route LIKE ?)");
    const like = `%${f.q.replace(/[%_\\]/g, (c) => `\\${c}`).slice(0, 80)}%`;
    params.push(like, like);
  }
  const where = conds.join(" AND ");
  const page = Math.max(1, Math.min(200, f.page ?? 1));
  const [[{ n }], rows] = await Promise.all([
    query<{ n: number }>(`SELECT COUNT(*) n FROM security_events e WHERE ${where}`, params),
    query<EventRow>(
      `SELECT e.id, e.created_at, e.category, e.severity, e.event, e.ip_hash, e.ip_prefix, e.user_id,
              COALESCE(u.email, u.phone) user_label, e.route, e.ua, e.detail_json
         FROM security_events e LEFT JOIN users u ON u.id = e.user_id
        WHERE ${where} ORDER BY e.id DESC LIMIT ? OFFSET ?`,
      [...params, EVENTS_PER_PAGE, (page - 1) * EVENTS_PER_PAGE],
    ),
  ]);
  return { rows, total: Number(n) };
}

export type SecurityOverview = {
  tablesReady: boolean;
  last24h: Record<SecurityCategory, number>;
  rateLimited24h: number;
  wouldBlock24h: number;
  autoBlocks24h: number;
  authFailures24h: number;
  exports24h: number;
  activeBlocks: number;
  activeAllows: number;
  offenders: { ip_prefix: string | null; ip_hash: string; n: number; categories: string; last_at: string }[];
  hourly: { hour: string; n: number; limited: number }[];
  service: { blocklistEntries: number; blocklistLoadedAt: number; blocklistOk: boolean; eventsQueued: number; eventsDropped: number; trackedIps: number };
  settings: SecuritySettings;
};

export async function securityOverview(): Promise<SecurityOverview> {
  await flushSecurityEvents().catch(() => 0);
  const settings = await loadSecuritySettings();
  const bl = blocklistStats();
  const q = eventQueueStats();
  const service = {
    blocklistEntries: bl.entries, blocklistLoadedAt: bl.loadedAt, blocklistOk: bl.ok, eventsQueued: q.queued, eventsDropped: q.dropped, trackedIps: trackedIpCount(),
  };
  const last24h = Object.fromEntries(CATEGORIES.map((c) => [c, 0])) as Record<SecurityCategory, number>;
  try {
    const [byCat, counts, blocks, offenders, hourly] = await Promise.all([
      query<{ category: SecurityCategory; n: number }>(
        "SELECT category, COUNT(*) n FROM security_events WHERE created_at > UTC_TIMESTAMP() - INTERVAL 1 DAY GROUP BY category",
      ),
      query<{ limited: number; would: number; auto: number; auth: number; exports: number }>(
        `SELECT SUM(category = 'rate_limit') limited, SUM(event = 'block.auto_would_block') would, SUM(event = 'block.auto') auto,
                SUM(category = 'auth' AND event LIKE '%failure%') auth, SUM(category = 'export') exports
           FROM security_events WHERE created_at > UTC_TIMESTAMP() - INTERVAL 1 DAY`,
      ),
      query<{ kind: string; n: number }>(
        `SELECT kind, COUNT(*) n FROM ip_blocks WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > UTC_TIMESTAMP()) GROUP BY kind`,
      ),
      query<{ ip_prefix: string | null; ip_hash: string; n: number; categories: string; last_at: string }>(
        `SELECT MAX(ip_prefix) ip_prefix, ip_hash, COUNT(*) n, GROUP_CONCAT(DISTINCT category ORDER BY category) categories, MAX(created_at) last_at
           FROM security_events
          WHERE created_at > UTC_TIMESTAMP() - INTERVAL 1 DAY AND ip_hash IS NOT NULL AND category IN ('rate_limit','bot','block','auth','authz')
          GROUP BY ip_hash ORDER BY n DESC LIMIT 10`,
      ),
      query<{ hour: string; n: number; limited: number }>(
        `SELECT DATE_FORMAT(created_at, '%Y-%m-%d %H:00') AS hour, COUNT(*) n, SUM(category = 'rate_limit') limited
           FROM security_events WHERE created_at > UTC_TIMESTAMP() - INTERVAL 1 DAY GROUP BY hour ORDER BY hour`,
      ),
    ]);
    for (const r of byCat) last24h[r.category] = Number(r.n);
    const c = counts[0] ?? { limited: 0, would: 0, auto: 0, auth: 0, exports: 0 };
    return {
      tablesReady: true,
      last24h,
      rateLimited24h: Number(c.limited ?? 0),
      wouldBlock24h: Number(c.would ?? 0),
      autoBlocks24h: Number(c.auto ?? 0),
      authFailures24h: Number(c.auth ?? 0),
      exports24h: Number(c.exports ?? 0),
      activeBlocks: Number(blocks.find((b) => b.kind === "block")?.n ?? 0),
      activeAllows: Number(blocks.find((b) => b.kind === "allow")?.n ?? 0),
      offenders: offenders.map((o) => ({ ...o, n: Number(o.n) })),
      hourly: hourly.map((h) => ({ hour: h.hour, n: Number(h.n), limited: Number(h.limited ?? 0) })),
      service,
      settings,
    };
  } catch {
    return {
      tablesReady: false, last24h, rateLimited24h: 0, wouldBlock24h: 0, autoBlocks24h: 0, authFailures24h: 0, exports24h: 0,
      activeBlocks: 0, activeAllows: 0, offenders: [], hourly: [], service, settings,
    };
  }
}

/** "2026-11-23 10:00:00" UTC → minutes from now (negative when past). */
export function minutesUntil(utc: string | null): number | null {
  const t = utcDateTimeToMs(utc);
  return t == null ? null : Math.round((t - Date.now()) / 60_000);
}

/* ---------- Blocked visitors (grouped block incidents, migration 036) ---------- */

export type OffendersResult = { tableReady: boolean; offenders: Offender[] };

/** Offenders with automatic blocks in the last `days` days, one per IP, with full incident history. */
export async function listOffenders(days = 90): Promise<OffendersResult> {
  try {
    const [incidents, rules] = await Promise.all([
      query<IncidentRow>(
        `SELECT i.id, i.block_id, i.ip, i.network, i.ua_fingerprint, i.user_agents_json, i.paths_json, i.request_count,
                i.window_seconds, i.rule, i.reasons_json, i.risk_score, i.first_seen_at, i.last_seen_at, i.blocked_at,
                i.expires_at, i.repeat_number, i.country, i.ip_source,
                b.revoked_at block_revoked_at, COALESCE(ru.email, ru.phone) revoked_by_label
           FROM security_block_incidents i
           LEFT JOIN ip_blocks b ON b.id = i.block_id
           LEFT JOIN users ru ON ru.id = b.revoked_by
          WHERE i.blocked_at > UTC_TIMESTAMP() - INTERVAL ? DAY
          ORDER BY i.id DESC LIMIT 2000`,
        [Math.min(3650, Math.max(1, Math.floor(days)))],
      ),
      query<ActiveRuleRow>(
        `SELECT id, ip_or_cidr, kind, source, expires_at FROM ip_blocks
          WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > UTC_TIMESTAMP())`,
      ),
    ]);
    const norm = incidents.map((r) => ({
      ...r,
      id: Number(r.id),
      block_id: r.block_id == null ? null : Number(r.block_id),
      request_count: Number(r.request_count),
      window_seconds: Number(r.window_seconds),
      risk_score: Number(r.risk_score),
      repeat_number: Number(r.repeat_number),
    }));
    return { tableReady: true, offenders: groupOffenders(norm, rules) };
  } catch {
    return { tableReady: false, offenders: [] };
  }
}

export const OFFENDER_ACTIONS = ["unblock", "block_permanently", "allow"] as const;
export type OffenderAction = (typeof OFFENDER_ACTIONS)[number];

function cleanReason(raw: string): { ok: true; reason: string } | { ok: false; message: string } {
  const reason = String(raw ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (reason.length < 5) return { ok: false, message: "Give a reason (at least 5 characters). It is shown in the audit log." };
  if (reason.length > 500) return { ok: false, message: "Keep the reason under 500 characters." };
  return { ok: true, reason };
}

/** Active block rows for exactly this address (manual and automatic). Ranges covering it are not touched. */
async function activeExactBlocks(ip: string): Promise<{ id: number; source: string }[]> {
  return query<{ id: number; source: string }>(
    `SELECT id, source FROM ip_blocks
      WHERE ip_or_cidr = ? AND kind = 'block' AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > UTC_TIMESTAMP())`,
    [ip],
  );
}

/**
 * Admin actions on one offender from the "Blocked visitors" view. Each writes the usual per-row audit entries
 * (security.block / security.allow / security.unblock) plus one security.offender_<action> summary entry.
 *  - unblock: revokes every active block of exactly this address (never deletes) and clears its in-memory risk
 *    signals, so it is not re-blocked instantly; a repeat of the behaviour blocks it again.
 *  - block_permanently: a manual block without expiry (refused for the admin's own address and loopback).
 *  - allow: an allowlist entry without expiry (skips every limit and block), then revokes its active blocks.
 */
export async function offenderAction(
  actorId: number,
  ipRaw: string,
  action: OffenderAction,
  reasonRaw: string,
  actorIp: string,
): Promise<{ ok: boolean; message: string }> {
  const ip = normalizeIp(ipRaw);
  if (!ip) return { ok: false, message: "That is not a valid IP address." };
  if (!OFFENDER_ACTIONS.includes(action)) return { ok: false, message: "Choose an action." };
  const r = cleanReason(reasonRaw);
  if (!r.ok) return r;
  const reason = r.reason;
  const before = await activeExactBlocks(ip);
  let message: string;
  if (action === "unblock") {
    if (!before.length) return { ok: false, message: `${ip} has no active block of its own. If a range covers it, remove that range under Blocks and allowlist.` };
    for (const b of before) {
      const res = await revokeIpRule(actorId, Number(b.id), reason, actorIp);
      if (!res.ok) return res;
    }
    clearSignals(ip);
    message = `Unblocked ${ip} (${before.length} block${before.length === 1 ? "" : "s"} revoked).`;
  } else if (action === "block_permanently") {
    const res = await addIpRule(actorId, { ipOrCidr: ip, kind: "block", minutes: 0, reason }, actorIp);
    if (!res.ok) return res;
    message = `Blocked ${ip} permanently (until removed).`;
  } else {
    const res = await addIpRule(actorId, { ipOrCidr: ip, kind: "allow", minutes: 0, reason }, actorIp);
    if (!res.ok) return res;
    for (const b of before) await revokeIpRule(actorId, Number(b.id), `Allowlisted: ${reason}`.slice(0, 500), actorIp);
    clearSignals(ip);
    message = `Allowlisted ${ip}${before.length ? ` and revoked ${before.length} active block(s)` : ""}.`;
  }
  await writeAudit(null, actorId, `security.offender_${action}`, "ip_offender", ip, {
    before: { active_block_ids: before.map((b) => Number(b.id)) },
    after: { action, reason },
  });
  logSecurityEvent({ category: "admin", severity: "medium", event: `security.offender_${action}`, userId: actorId, ip: actorIp, always: true, detail: { offender_hash: hashIp(ip), action } });
  return { ok: true, message };
}
