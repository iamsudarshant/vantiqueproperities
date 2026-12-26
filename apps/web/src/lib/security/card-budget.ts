import "server-only";
import { headers } from "next/headers";
import type { SessionUser } from "../auth";
import { noteSignal } from "./enforce";
import { logSecurityEvent } from "./events";
import { clientIpFromHeaders, isLoopback } from "./ip";
import { scaled, sharedLimiter, type LimitPolicy } from "./limiter";
import { ADDRESS_FACTOR, consumeVisitor } from "./visitor-limit";

/**
 * Daily budget of project cards served to one PUBLIC visitor across every list surface (owner decision 2026-11-24:
 * customers must never be able to take the whole data set). The page-depth cap (lib/access PUBLIC_MAX_PAGE) stops
 * one query from being walked to the end; this budget stops a visitor from splitting the data set into many
 * filtered queries (district x taluka x status x developer ...) and walking each of them.
 *
 *  - Anonymous visitors: keyed per ipKey() (address, or IPv6 /64) PLUS browser (User-Agent hash), with a 10× ceiling
 *    for the whole address (2026-11-25). Many Indian mobile users share one carrier-NAT IPv4 address (Jio, Airtel):
 *    keyed per address alone, the first heavy browser would have emptied the site for everyone behind it. A scraper
 *    that rotates its User-Agent is still stopped by the address ceiling. Exceeding either logs `bot.card_budget`
 *    and counts as record enumeration + a rate-limit strike for the risk score (lib/security/enforce.ts).
 *  - Signed-in customers (role 'user'): exempt from IP-based blocking (owner decision 2), but keyed per ACCOUNT, so a
 *    throwaway sign-up does not remove every volume control. Exceeding it logs `bot.card_budget_user` (high) and
 *    e-mails the admins once per account per day. The visitor sees a short "come back later" notice, never an error.
 *  - Staff (agent and above): no budget.
 *
 * Counted: cards and full map cards actually sent (24 per list page). Not counted: slim map pins (header data
 * public by owner decision, capped per request instead) and the project page itself. Weighted by RATE_LIMIT_MULTIPLIER
 * like every other policy (E2E raises it). In-memory, per process (same limitation as the other limiters).
 */

const DAY_MS = 24 * 3600_000;
export const CARD_BUDGET_ANON: LimitPolicy = { name: "cards-anon", limit: 3000, windowMs: DAY_MS };
export const CARD_BUDGET_USER: LimitPolicy = { name: "cards-user", limit: 6000, windowMs: DAY_MS };
/** Whole-address ceiling for anonymous visitors (all browsers behind one address / IPv6 /64 together). */
export const CARD_BUDGET_ANON_NETWORK_LIMIT = CARD_BUDGET_ANON.limit * ADDRESS_FACTOR;

export type CardBudgetResult = { ok: true } | { ok: false; retryAfterS: number };

declare global {
  var __vpCardBudgetAlerted: Map<number, number> | undefined;
}

const isStaff = (u: SessionUser | null) => !!u && (u.role === "agent" || u.role === "editor" || u.role === "admin");

/** Pure decision part (unit-tested with a private limiter). */
export function consumeCardBudgetFor(
  key: { kind: "anon"; ip: string; ua?: string | null } | { kind: "user"; userId: number },
  n: number,
  limiter = sharedLimiter(),
): CardBudgetResult {
  if (!(n > 0)) return { ok: true };
  if (key.kind === "user") {
    const r = limiter.consume(`u:${key.userId}`, scaled(CARD_BUDGET_USER), n);
    return r.ok ? { ok: true } : { ok: false, retryAfterS: r.retryAfterS };
  }
  const r = consumeVisitor(limiter, key.ip, key.ua, scaled(CARD_BUDGET_ANON), n);
  return r.ok ? { ok: true } : { ok: false, retryAfterS: r.retryAfterS };
}

/**
 * Takes `n` cards from the current visitor's daily budget. Staff always pass. Never throws (fails open).
 * `opts.anonymous: false` skips anonymous visitors (a route that already has its own per-IP id budget).
 */
export async function consumeCardBudget(user: SessionUser | null, n: number, route: string, opts: { anonymous?: boolean } = {}): Promise<CardBudgetResult> {
  try {
    if (isStaff(user) || !(n > 0)) return { ok: true };
    const h = await headers();
    const ip = clientIpFromHeaders(h);
    // Local development (2026-11-25): the owner's browser and every test browser share the loopback address, so a
    // day of testing exhausted one shared budget and the map lost its pins and list cards ("N projects in this map
    // area" over "No projects match"). Production keeps the cap: there, loopback means a proxy without TRUSTED_PROXY.
    if (process.env.NODE_ENV !== "production" && isLoopback(ip)) return { ok: true };
    const ctx = { route, ua: h.get("user-agent"), requestId: h.get("x-vp-request-id") };
    if (!user) {
      if (opts.anonymous === false) return { ok: true };
      const r = consumeCardBudgetFor({ kind: "anon", ip, ua: ctx.ua }, n);
      if (!r.ok) {
        logSecurityEvent({ category: "bot", severity: "medium", event: "bot.card_budget", ip, ...ctx, detail: { policy: CARD_BUDGET_ANON.name, cards: n } });
        noteSignal(ip, { kind: "enumeration" }, { ...ctx, validatedSession: false });
        noteSignal(ip, { kind: "strike", policy: CARD_BUDGET_ANON.name }, { ...ctx, validatedSession: false });
      }
      return r;
    }
    const r = consumeCardBudgetFor({ kind: "user", userId: user.id }, n);
    if (!r.ok) {
      logSecurityEvent({ category: "bot", severity: "high", event: "bot.card_budget_user", ip, userId: user.id, ...ctx, detail: { policy: CARD_BUDGET_USER.name, cards: n } });
      void alertStaffOnce(user, route);
    }
    return r;
  } catch {
    return { ok: true };
  }
}

/** One e-mail to the admins per account per day (best effort). */
async function alertStaffOnce(user: SessionUser, route: string): Promise<void> {
  try {
    const sent = (globalThis.__vpCardBudgetAlerted ??= new Map());
    const now = Date.now();
    if (now - (sent.get(user.id) ?? 0) < DAY_MS) return;
    sent.set(user.id, now);
    if (sent.size > 10_000) for (const [k, t] of sent) if (now - t > DAY_MS) sent.delete(k);
    const [{ adminEmails }, { sendMail }] = await Promise.all([import("../env"), import("../mail")]);
    const text =
      `Customer account #${user.id} reached its daily budget of ${CARD_BUDGET_USER.limit.toLocaleString("en-IN")} project cards ` +
      `(last request: ${route}). Further list pages show a "come back later" notice until the budget refills.\n\n` +
      "If this is scraping, deactivate the account in Admin -> Users. The event is logged as bot.card_budget_user in Admin -> Security.";
    for (const to of adminEmails()) await sendMail(to, "Customer account hit the project-card budget", text).catch(() => {});
  } catch {
    // alerts are best effort
  }
}
