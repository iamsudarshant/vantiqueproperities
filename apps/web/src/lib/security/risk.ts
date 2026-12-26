import { ipKey } from "./ip";
import type { SecuritySettings } from "./settings";

/**
 * Explainable risk score (security spec §6). No single signal blocks on its own except sustained rate-limit
 * violations; User-Agent hints only add to a score. Detection is probabilistic: a real browser can be automated and
 * an automated one can look real, so every block is temporary and reviewable on /admin/security.
 *
 * Weights (documented in docs/SECURITY.md; block threshold `risk_block_score`, default 80):
 *   rate-limit strikes   up to 80  (linear in 429 episodes within 10 min, full at `strikes_to_block`)
 *   enumeration          30        (card-id budget exceeded: systematic harvesting of project records)
 *   fake crawler         40        (claims Googlebot/Bingbot, DNS says otherwise)
 *   probe paths          15 each, max 45 (/wp-login.php, /.env, /.git/…)
 *   auth failures        5 each, max 30 (sign-in failures from the address within 10 min)
 *   automation UA        15        (curl, python-requests, headless browsers…)
 *   missing UA           10
 *   spoofed XFF chain    10        (direct origin, client-written multi-hop X-Forwarded-For)
 */

export type RiskSignals = {
  strikes: number;
  probes: number;
  authFailures: number;
  enumeration: boolean;
  fakeCrawler: boolean;
  automationUa: boolean;
  missingUa: boolean;
  spoofSuspect: boolean;
};

export type RiskLevel = "normal" | "low" | "moderate" | "high" | "block";
export type RiskResult = { score: number; level: RiskLevel; reasons: string[] };

export const RISK_WEIGHTS = {
  strikesMax: 80,
  enumeration: 30,
  fakeCrawler: 40,
  probeEach: 15,
  probeMax: 45,
  authFailureEach: 5,
  authFailureMax: 30,
  automationUa: 15,
  missingUa: 10,
  spoofSuspect: 10,
} as const;

export const EMPTY_SIGNALS: RiskSignals = {
  strikes: 0, probes: 0, authFailures: 0, enumeration: false, fakeCrawler: false, automationUa: false, missingUa: false, spoofSuspect: false,
};

export function scoreRisk(s: RiskSignals, settings: Pick<SecuritySettings, "riskBlockScore" | "strikesToBlock">): RiskResult {
  const W = RISK_WEIGHTS;
  const reasons: string[] = [];
  let score = 0;
  const add = (pts: number, why: string) => {
    if (pts > 0) {
      score += pts;
      reasons.push(`${why} (+${Math.round(pts)})`);
    }
  };
  add(Math.min(s.strikes / Math.max(1, settings.strikesToBlock), 1) * W.strikesMax, `${s.strikes} rate-limit strike(s) in 10 min`);
  if (s.enumeration) add(W.enumeration, "record enumeration");
  if (s.fakeCrawler) add(W.fakeCrawler, "fake search-crawler claim");
  add(Math.min(s.probes * W.probeEach, W.probeMax), `${s.probes} probe request(s)`);
  add(Math.min(s.authFailures * W.authFailureEach, W.authFailureMax), `${s.authFailures} sign-in failure(s)`);
  if (s.automationUa) add(W.automationUa, "automation user-agent");
  if (s.missingUa) add(W.missingUa, "no user-agent");
  if (s.spoofSuspect) add(W.spoofSuspect, "client-written X-Forwarded-For chain");
  score = Math.round(score);
  return { score, level: riskLevel(score, settings.riskBlockScore), reasons };
}

export function riskLevel(score: number, blockScore: number): RiskLevel {
  if (score >= blockScore) return "block";
  if (score >= blockScore * 0.6) return "high";
  if (score >= blockScore * 0.35) return "moderate";
  if (score > 0) return "low";
  return "normal";
}

const AUTOMATION_UA = /(curl|wget|python-requests|python-urllib|aiohttp|httpx|go-http-client|java\/|okhttp|libwww|scrapy|apache-httpclient|node-fetch|axios|undici|headlesschrome|phantomjs|puppeteer|playwright|selenium|webdriver)/i;
export function isAutomationUa(ua: string | null | undefined): boolean {
  return !!ua && AUTOMATION_UA.test(ua);
}

const PROBE_PATH = /(\.(php\d?|asp|aspx|jsp|cgi|env|git|svn|sql|bak|old|ini|ya?ml|log|DS_Store)(\/|$))|(^\/(wp-|wordpress|xmlrpc|phpmyadmin|pma\b|\.git|\.env|\.aws|\.ssh|cgi-bin|vendor\/phpunit|server-status|actuator|hnap1|boaform|owa\/|autodiscover|solr\/|console\/))/i;
/** Requests for paths that only vulnerability scanners ask for. */
export function isProbePath(pathname: string): boolean {
  return PROBE_PATH.test(pathname);
}

/* ---------- Per-IP signal tracker (in memory, shared in-process) ---------- */

type IpState = {
  strikes: number[]; // epoch ms of 429 episodes
  lastStrikeByPolicy: Map<string, number>;
  probes: number[];
  authFailures: number[];
  enumerationAt: number;
  fakeCrawler: boolean;
  automationUa: boolean;
  missingUa: boolean;
  spoofSuspect: boolean;
  lastFlagAt: number;
  /** Automatic blocks of this IP applied by this process (fallback repeat count when the DB is unreachable). */
  autoBlocks: number;
  activity: Activity;
  seen: number;
};

/** What an address did recently (for block incidents): reset after 10 idle minutes and after each block. */
export type Activity = {
  firstSeen: number;
  lastSeen: number;
  requests: number;
  paths: Map<string, number>;
  uas: Map<string, number>;
  country: string | null;
};

const MAX_PATHS = 40;
/** Distinct user agents tracked per address (enough to tell a shared carrier-NAT address from one client). */
const MAX_UAS = 12;
const OTHER_PATHS = "(other paths)";
const OTHER_UAS = "(other user-agents)";


declare global {
  var __vpRiskTracker: Map<string, IpState> | undefined;
}

const WINDOW_MS = 10 * 60_000;
/** A run of 429s for one policy counts as one strike per 10 s, so one over-eager burst is not five strikes. */
const STRIKE_EPISODE_MS = 10_000;

const newActivity = (now: number): Activity => ({ firstSeen: now, lastSeen: now, requests: 0, paths: new Map(), uas: new Map(), country: null });

function tracker(): Map<string, IpState> {
  globalThis.__vpRiskTracker ??= new Map();
  return globalThis.__vpRiskTracker;
}

/**
 * Signals are tracked per ipKey(): the address for IPv4, the /64 for IPv6 (lib/security/ip.ts), so rotating
 * addresses inside one IPv6 /64 still collects strikes. Every exported function accepts a full address or a key.
 */
function ipState(ipRaw: string, now: number): IpState {
  const ip = ipKey(ipRaw);
  const t = tracker();
  let s = t.get(ip);
  if (!s) {
    s = {
      strikes: [], lastStrikeByPolicy: new Map(), probes: [], authFailures: [], enumerationAt: 0, fakeCrawler: false,
      automationUa: false, missingUa: false, spoofSuspect: false, lastFlagAt: 0, autoBlocks: 0, activity: newActivity(now), seen: now,
    };
    t.set(ip, s);
    if (t.size > 20_000) {
      // Bounded memory: drop idle addresses (keeping ones this process blocked), then the oldest if still too many.
      for (const [k, v] of t) if (now - v.seen > WINDOW_MS && !v.autoBlocks) t.delete(k);
      if (t.size > 40_000) {
        let drop = t.size - 30_000;
        for (const k of t.keys()) {
          if (drop-- <= 0) break;
          if (k !== ip) t.delete(k);
        }
      }
    }
  }
  s.seen = now;
  return s;
}

const recent = (arr: number[], now: number, ms = WINDOW_MS) => {
  while (arr.length && now - arr[0] > ms) arr.shift();
  return arr.length;
};

export type SignalEvent =
  | { kind: "strike"; policy: string }
  | { kind: "probe" }
  | { kind: "auth_failure" }
  | { kind: "enumeration" }
  | { kind: "fake_crawler" }
  | { kind: "hints"; automationUa: boolean; missingUa: boolean; spoofSuspect: boolean };

/** Records a signal for `ip` and returns its current signals. A strike inside an ongoing episode is not re-counted. */
export function recordSignal(ip: string, e: SignalEvent, now = Date.now()): { signals: RiskSignals; counted: boolean } {
  const s = ipState(ip, now);
  let counted = true;
  switch (e.kind) {
    case "strike": {
      const last = s.lastStrikeByPolicy.get(e.policy) ?? 0;
      if (now - last < STRIKE_EPISODE_MS) counted = false;
      else {
        s.strikes.push(now);
        s.lastStrikeByPolicy.set(e.policy, now);
      }
      break;
    }
    case "probe": s.probes.push(now); break;
    case "auth_failure": s.authFailures.push(now); break;
    case "enumeration": s.enumerationAt = now; break;
    case "fake_crawler": s.fakeCrawler = true; break;
    case "hints":
      s.automationUa ||= e.automationUa;
      s.missingUa ||= e.missingUa;
      s.spoofSuspect ||= e.spoofSuspect;
      break;
  }
  return { signals: currentSignals(s, now), counted };
}

function currentSignals(s: IpState, now: number): RiskSignals {
  return {
    strikes: recent(s.strikes, now),
    probes: recent(s.probes, now),
    authFailures: recent(s.authFailures, now),
    enumeration: now - s.enumerationAt < WINDOW_MS,
    fakeCrawler: s.fakeCrawler,
    automationUa: s.automationUa,
    missingUa: s.missingUa,
    spoofSuspect: s.spoofSuspect,
  };
}

/** True at most once per 10 minutes per IP: limits "would block"/"blocked" decisions to one per episode. */
export function claimFlag(ip: string, now = Date.now()): boolean {
  const s = ipState(ip, now);
  if (now - s.lastFlagAt < WINDOW_MS) return false;
  s.lastFlagAt = now;
  return true;
}

/**
 * Records one request by an address that is not signed in: path (no query string) and User-Agent counts, request
 * total, and the edge-reported country. Feeds the block incident snapshot. Bounded: 40 paths, 12 user agents.
 */
export function recordActivity(ip: string, path: string, ua: string | null | undefined, country: string | null | undefined, now = Date.now()): void {
  const s = ipState(ip, now);
  let a = s.activity;
  if (now - a.lastSeen > WINDOW_MS) a = s.activity = newActivity(now);
  a.lastSeen = now;
  a.requests++;
  const p = path.slice(0, 200) || "/";
  if (a.paths.has(p) || a.paths.size < MAX_PATHS) a.paths.set(p, (a.paths.get(p) ?? 0) + 1);
  else a.paths.set(OTHER_PATHS, (a.paths.get(OTHER_PATHS) ?? 0) + 1);
  const u = (ua ?? "").slice(0, 300) || "(none)";
  if (a.uas.has(u) || a.uas.size < MAX_UAS) a.uas.set(u, (a.uas.get(u) ?? 0) + 1);
  else a.uas.set(OTHER_UAS, (a.uas.get(OTHER_UAS) ?? 0) + 1);
  if (country) a.country = country;
}

export type ActivitySnapshot = {
  firstSeen: number;
  lastSeen: number;
  requests: number;
  /** Most requested first. */
  paths: { path: string; count: number }[];
  userAgents: { ua: string; count: number }[];
  country: string | null;
};

/** Copy of an address's recent activity, most frequent paths and user agents first. */
export function snapshotActivity(ip: string, now = Date.now()): ActivitySnapshot {
  const a = tracker().get(ipKey(ip))?.activity ?? newActivity(now);
  const byCount = (m: Map<string, number>) => [...m.entries()].sort((x, y) => y[1] - x[1]);
  return {
    firstSeen: a.firstSeen,
    lastSeen: a.lastSeen,
    requests: a.requests,
    paths: byCount(a.paths).map(([path, count]) => ({ path, count })),
    userAgents: byCount(a.uas).map(([ua, count]) => ({ ua, count })),
    country: a.country,
  };
}

/**
 * After a block: forget the address's signals and activity, so that once the block expires it starts from zero and
 * is blocked again only if it repeats the behaviour. Returns how many blocks this process has applied to it.
 */
export function resetAfterBlock(ip: string, now = Date.now()): number {
  const s = ipState(ip, now);
  const n = ++s.autoBlocks;
  s.strikes = [];
  s.lastStrikeByPolicy = new Map();
  s.probes = [];
  s.authFailures = [];
  s.enumerationAt = 0;
  s.fakeCrawler = false;
  s.automationUa = false;
  s.missingUa = false;
  s.spoofSuspect = false;
  s.lastFlagAt = 0;
  s.activity = newActivity(now);
  return n;
}

/** Clears an address's signals without counting a block (admin "unblock now": no instant re-block). */
export function clearSignals(ip: string, now = Date.now()): void {
  const s = tracker().get(ipKey(ip));
  if (!s) return;
  const blocks = s.autoBlocks;
  resetAfterBlock(ip, now);
  s.autoBlocks = blocks;
}

/** Automatic blocks this process has applied to `ip`. */
export function localBlockCount(ip: string): number {
  return tracker().get(ipKey(ip))?.autoBlocks ?? 0;
}

export function trackedIpCount(): number {
  return tracker().size;
}

/** Test helper. */
export function resetRiskTrackerForTests(): void {
  globalThis.__vpRiskTracker = undefined;
}
