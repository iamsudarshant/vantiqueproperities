import { beforeEach, describe, expect, it } from "vitest";
import { claimFlag, EMPTY_SIGNALS, isAutomationUa, isProbePath, recordSignal, resetRiskTrackerForTests, riskLevel, scoreRisk } from "./risk";
import { DEFAULT_SETTINGS } from "./settings";

const S = DEFAULT_SETTINGS; // block at 80, strikes_to_block 5

describe("scoreRisk", () => {
  it("is zero and normal with no signals", () => {
    expect(scoreRisk(EMPTY_SIGNALS, S)).toEqual({ score: 0, level: "normal", reasons: [] });
  });
  it("does not block on User-Agent hints alone", () => {
    const r = scoreRisk({ ...EMPTY_SIGNALS, automationUa: true, missingUa: true, spoofSuspect: true }, S);
    expect(r.score).toBe(35);
    expect(r.level).not.toBe("block");
  });
  it("blocks on sustained rate-limit strikes", () => {
    expect(scoreRisk({ ...EMPTY_SIGNALS, strikes: 4 }, S).level).not.toBe("block");
    const r = scoreRisk({ ...EMPTY_SIGNALS, strikes: 5 }, S);
    expect(r.score).toBe(80);
    expect(r.level).toBe("block");
    expect(r.reasons[0]).toMatch(/5 rate-limit strike/);
  });
  it("blocks a fake crawler that also probes", () => {
    expect(scoreRisk({ ...EMPTY_SIGNALS, fakeCrawler: true, probes: 3 }, S).level).toBe("block");
    expect(scoreRisk({ ...EMPTY_SIGNALS, fakeCrawler: true }, S).level).toBe("moderate");
  });
  it("caps probe and auth-failure contributions", () => {
    expect(scoreRisk({ ...EMPTY_SIGNALS, probes: 100 }, S).score).toBe(45);
    expect(scoreRisk({ ...EMPTY_SIGNALS, authFailures: 100 }, S).score).toBe(30);
  });
  it("levels follow the configured threshold", () => {
    expect(riskLevel(79, 80)).toBe("high");
    expect(riskLevel(80, 80)).toBe("block");
    expect(riskLevel(30, 80)).toBe("moderate");
    expect(riskLevel(5, 80)).toBe("low");
  });
});

describe("signal tracker", () => {
  beforeEach(() => resetRiskTrackerForTests());
  it("counts a run of 429s as one strike per 10 s episode", () => {
    const t0 = 1_000_000;
    expect(recordSignal("1.2.3.4", { kind: "strike", policy: "page" }, t0).counted).toBe(true);
    expect(recordSignal("1.2.3.4", { kind: "strike", policy: "page" }, t0 + 500).counted).toBe(false);
    const r = recordSignal("1.2.3.4", { kind: "strike", policy: "page" }, t0 + 11_000);
    expect(r.counted).toBe(true);
    expect(r.signals.strikes).toBe(2);
  });
  it("forgets strikes after 10 minutes", () => {
    const t0 = 1_000_000;
    recordSignal("1.2.3.4", { kind: "strike", policy: "page" }, t0);
    expect(recordSignal("1.2.3.4", { kind: "probe" }, t0 + 11 * 60_000).signals.strikes).toBe(0);
  });
  it("claims one decision per IP per 10 minutes", () => {
    expect(claimFlag("5.6.7.8", 1_000_000)).toBe(true);
    expect(claimFlag("5.6.7.8", 1_000_000 + 60_000)).toBe(false);
    expect(claimFlag("5.6.7.8", 1_000_000 + 11 * 60_000)).toBe(true);
  });
});

describe("heuristics", () => {
  it("flags automation clients but not browsers or AI crawlers", () => {
    expect(isAutomationUa("curl/8.4.0")).toBe(true);
    expect(isAutomationUa("python-requests/2.31")).toBe(true);
    expect(isAutomationUa("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/120.0 Safari/537.36")).toBe(true);
    expect(isAutomationUa("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36")).toBe(false);
    expect(isAutomationUa("Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)")).toBe(false);
  });
  it("flags scanner paths but not the app's own vendor assets", () => {
    expect(isProbePath("/wp-login.php")).toBe(true);
    expect(isProbePath("/.env")).toBe(true);
    expect(isProbePath("/.git/config")).toBe(true);
    expect(isProbePath("/vendor/phpunit/src/Util/PHP/eval-stdin.php")).toBe(true);
    expect(isProbePath("/vendor/maplibre/maplibre-gl-worker.mjs")).toBe(false);
    expect(isProbePath("/projects/solitaire-b-p51700000197")).toBe(false);
  });
});
