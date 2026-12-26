import { activeAutoBlocksIn, addLocalEntry, blocklistDecision } from "./blocklist";
import { recentlyVerifiedCrawler } from "./crawler";
import { hashIp, logSecurityEvent } from "./events";
import { insertIncident, isSharedActivity, priorIncidentCount, SHARED_ADDRESS_RULE } from "./incidents";
import { autoBlockTarget, autoBlockTrustProblem, ipKey, ipNetwork, isLoopback, parseCidr, UNKNOWN_IP } from "./ip";
import { claimFlag, localBlockCount, recordSignal, resetAfterBlock, scoreRisk, snapshotActivity, type RiskResult, type SignalEvent } from "./risk";
import { hasSessionMarker } from "./session";
import { securitySettings, type SecuritySettings } from "./settings";

/**
 * Turns risk signals into decisions. Shared by src/proxy.ts (rate limits, probes, fake crawlers) and the route
 * handlers / auth code (route limits, enumeration, sign-in failures), all in one process.
 *
 * When the score of an address reaches `risk_block_score`:
 *   - auto_block_enabled = 1 (default since 2026-11-24): a temporary ip_blocks row (source 'auto') of
 *     `auto_block_minutes` (30) is written and applied in this process at once, together with a
 *     security_block_incidents row (paths, user agents, counts, reasons, repeat number). The address's signals are
 *     then reset, so when the block expires access returns, and only a repeat of the behaviour blocks it again
 *     (a new incident with the next repeat number, another 30 minutes);
 *   - auto_block_enabled = 0 (log-only): a `block.auto_would_block` event is recorded, nobody is blocked.
 * Never auto-blocked, whatever the score: signed-in requests (validated session), verified search crawlers (on this
 * request or verified by DNS in the last 24 h), allowlisted and unknown addresses, and loopback (a missing
 * TRUSTED_PROXY behind a local reverse proxy would make every visitor look like 127.0.0.1) unless the test-only
 * `auto_block_loopback` setting is on outside production. In production with TRUSTED_PROXY unset (direct origin)
 * NOTHING is auto-blocked: the client chooses its own X-Forwarded-For there and could get any address blocked.
 *
 * Keys and limits (review 2026-11-24):
 *  - signals and blocks are per ipKey(): the address for IPv4, the /64 for IPv6 (the block row is the /64 CIDR);
 *  - a SHARED address (many User-Agent families: carrier-grade NAT) is not blocked; an incident with rule
 *    SHARED_ADDRESS_RULE is recorded instead and the per-address rate limits keep applying;
 *  - at most AUTO_BLOCKS_PER_NETWORK active automatic blocks per /24 (IPv4) or /48 (IPv6): the next one becomes a
 *    single 30-minute block of that network; at most AUTO_BLOCKS_PER_MINUTE new automatic blocks per process per
 *    minute (beyond that: "would block" only), so a flood cannot grow ip_blocks without bound.
 */

export const AUTO_BLOCKS_PER_NETWORK = 8;
export const AUTO_BLOCKS_PER_MINUTE = 30;

export type SignalContext = {
  route?: string | null;
  ua?: string | null;
  requestId?: string | null;
  verifiedCrawler?: boolean;
  /**
   * True when the request carries a validated session. Leave undefined when unknown: the request's signed
   * `x-vp-session` marker is then checked (route handlers), so signed-in visitors are never auto-blocked.
   */
  validatedSession?: boolean;
  /** How the client IP was resolved (stored on the incident). */
  ipSource?: string | null;
};

/** `auto_block_loopback` is honoured only outside production builds or on the E2E server. */
export function loopbackBlockingAllowed(settings: Pick<SecuritySettings, "autoBlockLoopback">, env: NodeJS.ProcessEnv = process.env): boolean {
  return settings.autoBlockLoopback && (env.NODE_ENV !== "production" || !!env.E2E_SERVER_MODE);
}

/** Why an address at the threshold must not be blocked, or null. Pure apart from the block list lookup. */
export function autoBlockSkipReason(ip: string, ctx: SignalContext, settings: SecuritySettings, allowlisted = blocklistDecision(ip).action === "allow"): string | null {
  if (!ip || ip === UNKNOWN_IP) return "unknown address";
  if (ctx.validatedSession) return "signed-in session";
  if (ctx.verifiedCrawler) return "verified search crawler";
  if (allowlisted) return "allowlisted";
  if (isLoopback(ip) && !loopbackBlockingAllowed(settings)) return "loopback address (check TRUSTED_PROXY)";
  const trust = autoBlockTrustProblem();
  if (trust) return trust;
  if (recentlyVerifiedCrawler(ip)) return "address verified as a search crawler";
  return null;
}

declare global {
  var __vpAutoBlockRate: number[] | undefined;
}

/** Takes one slot of the per-minute automatic-block budget; false when the process already made too many. */
function takeAutoBlockSlot(now = Date.now()): boolean {
  const times = (globalThis.__vpAutoBlockRate ??= []);
  while (times.length && now - times[0] > 60_000) times.shift();
  if (times.length >= AUTO_BLOCKS_PER_MINUTE) return false;
  times.push(now);
  return true;
}

declare global {
  var __vpAutoBlockInflight: Set<string> | undefined;
}

const inflight = () => (globalThis.__vpAutoBlockInflight ??= new Set());

export function noteSignal(ip: string, e: SignalEvent, ctx: SignalContext = {}): void {
  try {
    if (ctx.validatedSession) return; // signed-in visitors are not risk-scored (owner decision 2026-11-24)
    const { signals, counted } = recordSignal(ip, e); // keyed by ipKey(ip) inside risk.ts
    if (!counted) return;
    const settings = securitySettings();
    const risk = scoreRisk(signals, settings);
    if (risk.level !== "block") return;
    const listed = blocklistDecision(ip);
    if (listed.action === "block") return; // already blocked (the address, its /64 or a range): nothing to decide
    const skip = autoBlockSkipReason(ip, ctx, settings, listed.action === "allow");
    if (skip || !settings.autoBlockEnabled) {
      logWouldBlock(ip, risk, ctx, settings, skip);
      return;
    }
    if (isSharedActivity(snapshotActivity(ip))) {
      recordSharedAddress(ip, risk, ctx);
      return;
    }
    const key = ipKey(ip);
    const busy = inflight();
    if (busy.has(key)) return;
    if (!takeAutoBlockSlot()) {
      logWouldBlock(ip, risk, ctx, settings, `more than ${AUTO_BLOCKS_PER_MINUTE} automatic blocks in the last minute`);
      return;
    }
    busy.add(key);
    void applyAutoBlock(ip, risk, ctx, settings).finally(() => busy.delete(key));
  } catch {
    // risk evaluation must never break a request
  }
}

/**
 * A shared (carrier-NAT) address at the threshold: no block, one incident per 10 minutes (rule SHARED_ADDRESS_RULE,
 * no ip_blocks row) so Admin -> Security shows it, plus a "would block" event.
 */
function recordSharedAddress(ip: string, risk: RiskResult, ctx: SignalContext): void {
  if (!claimFlag(ip)) return;
  const activity = snapshotActivity(ip);
  logSecurityEvent({
    ip, route: ctx.route, ua: ctx.ua, requestId: ctx.requestId, always: true,
    category: "block", severity: "medium", event: "block.auto_would_block",
    detail: { score: risk.score, reasons: risk.reasons, mode: "enabled", skipped: "shared address (many user agents): rate-limited, not blocked", user_agents: activity.userAgents.length },
  });
  void (async () => {
    let prior = localBlockCount(ip);
    try {
      prior = Math.max(prior, await priorIncidentCount(ip, autoBlockTarget(ip)));
    } catch {
      // count unavailable: use this process's count
    }
    await insertIncident({
      ip, ipHash: hashIp(ip), ipSource: ctx.ipSource ?? null, activity, rule: SHARED_ADDRESS_RULE, reasons: risk.reasons, score: risk.score,
      minutes: 0, repeat: Math.max(1, prior), blockId: null,
    });
  })().catch(() => {});
}

function logWouldBlock(ip: string, risk: RiskResult, ctx: SignalContext, settings: SecuritySettings, skipped: string | null): void {
  if (!claimFlag(ip)) return; // one "would block" record per IP per 10 minutes
  logSecurityEvent({
    ip, route: ctx.route, ua: ctx.ua, requestId: ctx.requestId, always: true,
    category: "block",
    severity: "medium",
    event: "block.auto_would_block",
    detail: { score: risk.score, reasons: risk.reasons, mode: settings.autoBlockEnabled ? "enabled" : "log_only", skipped },
  });
}

/** Route handlers: is the current request signed in? (signed marker from the proxy; false outside a request). */
async function requestIsSignedIn(): Promise<boolean> {
  try {
    const { headers } = await import("next/headers");
    return hasSessionMarker(await headers());
  } catch {
    return false;
  }
}

async function applyAutoBlock(ip: string, risk: RiskResult, ctx: SignalContext, settings: SecuritySettings): Promise<void> {
  if (ctx.validatedSession === undefined && (await requestIsSignedIn())) {
    logWouldBlock(ip, risk, ctx, settings, "signed-in session");
    return;
  }
  const minutes = settings.autoBlockMinutes;
  const activity = snapshotActivity(ip);
  const rule = risk.reasons[0]?.replace(/\s*\(\+\d+\)$/, "").slice(0, 80) ?? "risk score";
  // IPv4: the address; IPv6: its /64. Past AUTO_BLOCKS_PER_NETWORK active blocks in one /24 (/48), block the network.
  let target = autoBlockTarget(ip);
  const network = ipNetwork(ip);
  const netCidr = network ? parseCidr(network) : null;
  let collapsed = false;
  if (netCidr && activeAutoBlocksIn(netCidr) >= AUTO_BLOCKS_PER_NETWORK) {
    target = netCidr.text;
    collapsed = true;
  }
  try {
    const { execute } = await import("../db");
    let prior = localBlockCount(ip);
    try {
      prior = Math.max(prior, await priorIncidentCount(ip, target));
    } catch {
      // count unavailable: use this process's count
    }
    const repeat = prior + 1;
    const scope = collapsed
      ? ` Network ${target} blocked: ${AUTO_BLOCKS_PER_NETWORK} or more addresses in it were already blocked.`
      : target !== ip ? ` Covers ${target}.` : "";
    const res = await execute(
      `INSERT INTO ip_blocks (ip_or_cidr, ip_hash, kind, reason, source, rule, expires_at)
       VALUES (?, ?, 'block', ?, 'auto', ?, UTC_TIMESTAMP() + INTERVAL ? MINUTE)`,
      [target, hashIp(ip), `Automatic (offence #${repeat}): risk score ${risk.score}. ${risk.reasons.join("; ")}.${scope}`.slice(0, 500), rule, minutes],
    );
    const blockId = Number(res.insertId);
    const cidr = parseCidr(target);
    // Applied in this process at once; other processes pick the row up on their next 30 s reload (no forced full
    // reload per block, which a flood of blocks would turn into a reload storm).
    if (cidr) addLocalEntry({ id: blockId, cidr, kind: "block", source: "auto", expiresAt: Date.now() + minutes * 60_000 });
    resetAfterBlock(ip);
    let incidentId: number | null = null;
    try {
      incidentId = await insertIncident({
        ip, ipHash: hashIp(ip), ipSource: ctx.ipSource ?? null, activity, rule, reasons: risk.reasons, score: risk.score, minutes, repeat, blockId,
      });
    } catch (err) {
      logSecurityEvent({
        ip, category: "system", severity: "medium", event: "block.incident_failed", always: true,
        detail: { block_id: blockId, error: err instanceof Error ? err.message.slice(0, 200) : "unknown" },
      });
    }
    logSecurityEvent({
      ip, route: ctx.route, ua: ctx.ua, requestId: ctx.requestId, always: true,
      category: "block", severity: "high", event: "block.auto",
      detail: { score: risk.score, reasons: risk.reasons, minutes, repeat, block_id: blockId, incident_id: incidentId, requests: activity.requests, target, collapsed },
    });
  } catch (err) {
    logSecurityEvent({
      ip, category: "system", severity: "medium", event: "block.auto_failed", always: true,
      detail: { score: risk.score, error: err instanceof Error ? err.message.slice(0, 200) : "unknown" },
    });
  }
}
