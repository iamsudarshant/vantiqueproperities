import { describe, expect, it } from "vitest";
import { DomainLimiter, PipelineFetcher, detectBlock, type Clock } from "./limiter";

/** Deterministic clock: sleeps resolve only when the test advances time. */
class FakeClock implements Clock {
  t = 0;
  private timers: { at: number; resolve: () => void }[] = [];
  now = () => this.t;
  sleep = (ms: number) => new Promise<void>((r) => this.timers.push({ at: this.t + ms, resolve: r }));
  async flush() {
    for (let i = 0; i < 50; i++) await Promise.resolve();
  }
  /** Fire timers in time order until none are left. */
  async runAll(max = 10_000) {
    for (let i = 0; i < max; i++) {
      await this.flush();
      if (!this.timers.length) return;
      this.timers.sort((a, b) => a.at - b.at);
      const n = this.timers.shift()!;
      this.t = Math.max(this.t, n.at);
      n.resolve();
    }
  }
}

describe("DomainLimiter", () => {
  it("spaces request starts 2 s apart per domain without jitter", async () => {
    const clock = new FakeClock();
    const lim = new DomainLimiter({ clock, random: () => 0 });
    const starts: number[] = [];
    const all = Promise.all([1, 2, 3].map(() => lim.schedule("a.test", async () => void starts.push(clock.now()))));
    await clock.runAll();
    await all;
    expect(starts).toEqual([0, 2000, 4000]);
  });

  it("adds jitter so gaps stay within 2–3 s", async () => {
    const clock = new FakeClock();
    const lim = new DomainLimiter({ clock, random: () => 0.999 });
    const starts: number[] = [];
    const all = Promise.all([1, 2, 3, 4].map(() => lim.schedule("a.test", async () => void starts.push(clock.now()))));
    await clock.runAll();
    await all;
    for (let i = 1; i < starts.length; i++) {
      const gap = starts[i] - starts[i - 1];
      expect(gap).toBeGreaterThanOrEqual(2000);
      expect(gap).toBeLessThan(3000);
    }
  });

  it("keeps different domains independent", async () => {
    const clock = new FakeClock();
    const lim = new DomainLimiter({ clock, random: () => 0 });
    const starts: Record<string, number> = {};
    const all = Promise.all(["a.test", "b.test"].map((d) => lim.schedule(d, async () => void (starts[d] = clock.now()))));
    await clock.runAll();
    await all;
    expect(starts).toEqual({ "a.test": 0, "b.test": 0 });
  });

  it("never has more than 4 requests in flight per domain (even if asked for more)", async () => {
    const clock = new FakeClock();
    const lim = new DomainLimiter({ clock, minIntervalMs: 0, jitterMs: 0, maxConcurrent: 10 });
    expect(lim.maxConcurrent).toBe(4);
    let active = 0;
    let peak = 0;
    const gates: (() => void)[] = [];
    const tasks = Array.from({ length: 7 }, () =>
      lim.schedule("a.test", async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise<void>((r) => gates.push(r));
        active--;
      }),
    );
    await clock.flush();
    expect(active).toBe(4);
    expect(lim.snapshot("a.test").waiting).toBe(3);
    while (gates.length) {
      gates.shift()!();
      await clock.flush();
    }
    await clock.flush();
    while (gates.length) {
      gates.shift()!();
      await clock.flush();
    }
    await Promise.all(tasks);
    expect(peak).toBe(4);
  });

  it("backs off exponentially after 429/5xx and honours a longer Retry-After", async () => {
    const clock = new FakeClock();
    const lim = new DomainLimiter({ clock, random: () => 0 });
    expect(lim.penalize("a.test")).toBe(5000);
    expect(lim.penalize("a.test")).toBe(10000);
    expect(lim.penalize("a.test", 60_000)).toBe(60_000);
    let started = -1;
    const p = lim.schedule("a.test", async () => void (started = clock.now()));
    await clock.runAll();
    await p;
    expect(started).toBe(60_000);
    lim.reward("a.test");
    expect(lim.penalize("a.test")).toBe(5000);
  });

  it("caps backoff at 5 minutes", () => {
    const lim = new DomainLimiter({ clock: new FakeClock() });
    let w = 0;
    for (let i = 0; i < 20; i++) w = lim.penalize("a.test");
    expect(w).toBe(300_000);
  });

  it("applies a longer Crawl-delay interval", async () => {
    const clock = new FakeClock();
    const lim = new DomainLimiter({ clock, random: () => 0 });
    lim.setMinInterval("a.test", 10_000);
    const starts: number[] = [];
    const all = Promise.all([1, 2].map(() => lim.schedule("a.test", async () => void starts.push(clock.now()))));
    await clock.runAll();
    await all;
    expect(starts).toEqual([0, 10_000]);
  });
});

describe("PipelineFetcher", () => {
  const res = (status: number, body = "", headers: Record<string, string> = {}) => new Response(status === 204 ? null : body, { status, headers });

  it("checks robots.txt, retries a 429 after backoff, and returns the body", async () => {
    const clock = new FakeClock();
    const calls: { url: string; at: number }[] = [];
    let n = 0;
    const fetchImpl = async (url: string) => {
      calls.push({ url, at: clock.now() });
      if (url.endsWith("/robots.txt")) return res(200, "User-agent: *\nDisallow: /private/\n");
      n++;
      return n === 1 ? res(429, "slow down", { "retry-after": "7" }) : res(200, "<html>ok</html>", { "content-type": "text/html" });
    };
    const f = new PipelineFetcher({ clock, fetchImpl, limiter: new DomainLimiter({ clock, random: () => 0 }) });
    const p = f.get("https://x.test/page");
    await clock.runAll();
    const r = await p;
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.text()).toBe("<html>ok</html>");
    expect(calls.map((c) => c.at)).toEqual([0, 2000, 9000]); // robots, 429, retry after Retry-After 7 s
  });

  it("refuses robots-disallowed paths without fetching them", async () => {
    const clock = new FakeClock();
    const urls: string[] = [];
    const fetchImpl = async (url: string) => {
      urls.push(url);
      return res(200, "User-agent: *\nDisallow: /private/\n");
    };
    const f = new PipelineFetcher({ clock, fetchImpl });
    const p = f.get("https://x.test/private/a");
    await clock.runAll();
    const r = await p;
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errorCode).toBe("robots_disallowed");
    expect(urls).toEqual(["https://x.test/robots.txt"]);
  });

  it("treats a 403 robots.txt as disallow-all and refuses off-site redirects", async () => {
    const clock = new FakeClock();
    const f1 = new PipelineFetcher({ clock, fetchImpl: async () => res(403) });
    const p1 = f1.get("https://blocked.test/");
    await clock.runAll();
    expect((await p1).ok).toBe(false);

    const f2 = new PipelineFetcher({
      clock,
      fetchImpl: async (url: string) => (url.endsWith("/robots.txt") ? res(404) : res(302, "", { location: "https://elsewhere.test/x" })),
    });
    const p2 = f2.get("https://site.test/a");
    await clock.runAll();
    const r2 = await p2;
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.errorCode).toBe("redirect_offsite");
  });

  it("gives up after maxRetries on persistent 5xx", async () => {
    const clock = new FakeClock();
    const f = new PipelineFetcher({ clock, maxRetries: 2, fetchImpl: async (url: string) => (url.endsWith("/robots.txt") ? res(404) : res(503)) });
    const p = f.get("https://down.test/a");
    await clock.runAll();
    const r = await p;
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errorCode).toBe("http_5xx");
  });
});

describe("detectBlock", () => {
  it("recognises CAPTCHA and login walls", () => {
    expect(detectBlock('<div class="g-recaptcha" data-sitekey="x"></div>')).toBe("captcha");
    expect(detectBlock('<img id="captchaImage"><input name="captcha_code">')).toBe("captcha");
    expect(detectBlock('<form><input type="password" name="pw"></form>')).toBe("auth");
    expect(detectBlock("<h1>Project details</h1>")).toBeNull();
  });
});
