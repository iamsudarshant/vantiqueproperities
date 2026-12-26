import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

import { CARD_BUDGET_ANON, CARD_BUDGET_ANON_NETWORK_LIMIT, CARD_BUDGET_USER, consumeCardBudgetFor } from "./card-budget";
import { SlidingWindowLimiter } from "./limiter";

describe("daily card budget (owner decision 2026-11-24)", () => {
  it("anonymous visitors: per address, IPv6 per /64; past the budget nothing more is served", () => {
    const l = new SlidingWindowLimiter();
    expect(consumeCardBudgetFor({ kind: "anon", ip: "2001:db8:1:2::a" }, CARD_BUDGET_ANON.limit - 24, l).ok).toBe(true);
    // A new address inside the same /64 shares the budget.
    expect(consumeCardBudgetFor({ kind: "anon", ip: "2001:db8:1:2::b" }, 24, l).ok).toBe(true);
    expect(consumeCardBudgetFor({ kind: "anon", ip: "2001:db8:1:2:ffff::c" }, 24, l)).toMatchObject({ ok: false });
    expect(consumeCardBudgetFor({ kind: "anon", ip: "2001:db8:1:3::1" }, 24, l).ok).toBe(true);
    expect(consumeCardBudgetFor({ kind: "anon", ip: "203.0.113.7" }, 0, l).ok).toBe(true);
  });
  it("anonymous visitors behind one carrier-NAT address: each browser has its own budget, the address a 10x ceiling", () => {
    const l = new SlidingWindowLimiter();
    const ip = "49.36.10.20"; // shared mobile IPv4
    const phone = (i: number) => `Mozilla/5.0 (Linux; Android 14; Phone ${i}) Chrome/131`;
    expect(consumeCardBudgetFor({ kind: "anon", ip, ua: phone(1) }, CARD_BUDGET_ANON.limit, l).ok).toBe(true);
    expect(consumeCardBudgetFor({ kind: "anon", ip, ua: phone(1) }, 1, l).ok).toBe(false); // that browser is done
    expect(consumeCardBudgetFor({ kind: "anon", ip, ua: phone(2) }, 24, l).ok).toBe(true); // a neighbour is not
    // A scraper rotating User-Agents on the same address is stopped by the address ceiling.
    let i = 3;
    let used = CARD_BUDGET_ANON.limit + 24;
    while (used + CARD_BUDGET_ANON.limit <= CARD_BUDGET_ANON_NETWORK_LIMIT) {
      expect(consumeCardBudgetFor({ kind: "anon", ip, ua: phone(i++) }, CARD_BUDGET_ANON.limit, l).ok).toBe(true);
      used += CARD_BUDGET_ANON.limit;
    }
    expect(consumeCardBudgetFor({ kind: "anon", ip, ua: phone(i++) }, CARD_BUDGET_ANON.limit, l).ok).toBe(false);
  });
  it("signed-in customers: per account, whatever address they use", () => {
    const l = new SlidingWindowLimiter();
    expect(consumeCardBudgetFor({ kind: "user", userId: 42 }, CARD_BUDGET_USER.limit, l).ok).toBe(true);
    expect(consumeCardBudgetFor({ kind: "user", userId: 42 }, 1, l).ok).toBe(false);
    expect(consumeCardBudgetFor({ kind: "user", userId: 43 }, 1, l).ok).toBe(true);
  });
});
