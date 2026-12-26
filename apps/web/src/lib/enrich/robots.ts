/**
 * Pure robots.txt parser and matcher (RFC 9309 semantics, plus the widely used Crawl-delay extension).
 *
 *  - Groups: one or more consecutive `User-agent` lines followed by rules. Rules before any
 *    `User-agent` line are ignored. A `User-agent` line after a rule starts a new group.
 *  - Group selection: every group naming our product token (case-insensitive, version suffix ignored)
 *    is merged; if there is none, every `User-agent: *` group is merged; if there is none, all is allowed.
 *  - Matching: `*` matches any run of characters, a trailing `$` anchors the end. The longest matching
 *    pattern wins; on a tie `Allow` wins (least restrictive, as Google and RFC 9309 do).
 *  - An empty `Disallow:` value means "nothing disallowed" and adds no rule.
 *  - `/robots.txt` itself is always allowed.
 *  - `Crawl-delay` (seconds) is read from the selected group(s); the largest value wins.
 */

export type RobotsRule = { allow: boolean; pattern: string; re: RegExp; length: number };
type Group = { agents: string[]; rules: RobotsRule[]; crawlDelay: number | null };

export type RobotsPolicy = {
  /** Which group was applied: our token, '*', or none (no applicable group: everything allowed). */
  matchedAgent: "token" | "*" | "none";
  rules: RobotsRule[];
  crawlDelaySec: number | null;
  sitemaps: string[];
};

/** Our robots product token, e.g. from "MMR-Property-Map/0.1 (...)" → "mmr-property-map". */
export function productToken(userAgent: string): string {
  return userAgent.split("/")[0].trim().toLowerCase();
}

function compilePattern(pattern: string): RegExp {
  let p = pattern;
  let anchored = false;
  if (p.endsWith("$")) {
    anchored = true;
    p = p.slice(0, -1);
  }
  const body = p
    .split("*")
    .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${body}${anchored ? "$" : ""}`);
}

/** Normalise a pattern or path so percent-encoding differences do not matter (e.g. %7E vs ~). */
function normPath(s: string): string {
  try {
    // Decode only unreserved characters; keep reserved ones (%2F etc.) encoded.
    return s.replace(/%([0-9a-f]{2})/gi, (m, hex) => {
      const c = String.fromCharCode(parseInt(hex, 16));
      return /[A-Za-z0-9\-._~]/.test(c) ? c : m.toUpperCase();
    });
  } catch {
    return s;
  }
}

function parseGroups(text: string): { groups: Group[]; sitemaps: string[] } {
  const groups: Group[] = [];
  const sitemaps: string[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;
  // Strip a UTF-8 BOM; accept \n, \r\n and \r line endings.
  for (const rawLine of text.replace(/^﻿/, "").split(/\r\n|\r|\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2].trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [], crawlDelay: null };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    if (key === "sitemap") {
      if (value) sitemaps.push(value);
      continue;
    }
    if (key !== "allow" && key !== "disallow" && key !== "crawl-delay") continue; // unknown lines (Host:, Clean-param:…) are ignored
    lastWasAgent = false;
    if (!current) continue; // rules before any user-agent line are ignored
    if (key === "allow" || key === "disallow") {
      if (!value) continue;
      const pattern = normPath(value.startsWith("/") || value.startsWith("*") ? value : `/${value}`);
      current.rules.push({ allow: key === "allow", pattern, re: compilePattern(pattern), length: pattern.length });
    } else if (key === "crawl-delay") {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) current.crawlDelay = Math.max(current.crawlDelay ?? 0, n);
    }
  }
  return { groups, sitemaps };
}

export function parseRobots(text: string, userAgent: string): RobotsPolicy {
  const token = productToken(userAgent);
  const { groups, sitemaps } = parseGroups(text);
  const agentMatches = (a: string) => {
    const name = a.split("/")[0].trim();
    return name !== "*" && name === token;
  };
  let selected = groups.filter((g) => g.agents.some(agentMatches));
  let matchedAgent: RobotsPolicy["matchedAgent"] = "token";
  if (selected.length === 0) {
    selected = groups.filter((g) => g.agents.includes("*"));
    matchedAgent = selected.length ? "*" : "none";
  }
  const rules = selected.flatMap((g) => g.rules);
  const delays = selected.map((g) => g.crawlDelay).filter((d): d is number => d != null);
  return { matchedAgent, rules, crawlDelaySec: delays.length ? Math.max(...delays) : null, sitemaps };
}

/** Is this path (path + optional query, e.g. "/projects/x?a=1") allowed by the policy? */
export function isAllowed(policy: RobotsPolicy, pathAndQuery: string): boolean {
  const path = normPath(pathAndQuery || "/");
  if (path === "/robots.txt") return true;
  let best: RobotsRule | null = null;
  for (const r of policy.rules) {
    if (!r.re.test(path)) continue;
    if (!best || r.length > best.length || (r.length === best.length && r.allow && !best.allow)) best = r;
  }
  return best ? best.allow : true;
}

/** Policy that blocks everything (robots.txt unreachable / server error / access denied). */
export function disallowAll(): RobotsPolicy {
  const pattern = "/";
  return { matchedAgent: "*", rules: [{ allow: false, pattern, re: compilePattern(pattern), length: 1 }], crawlDelaySec: null, sitemaps: [] };
}

/** Policy that allows everything (robots.txt absent: 404/410). */
export function allowAll(): RobotsPolicy {
  return { matchedAgent: "none", rules: [], crawlDelaySec: null, sitemaps: [] };
}
