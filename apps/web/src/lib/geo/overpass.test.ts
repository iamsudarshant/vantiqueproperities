import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OverpassClient, fetchTile, isIncomplete, splitTile, tileGrid, tileKey } from "./overpass";

const ok = (elements: unknown[]) => ({ ok: true, status: 200, text: async () => JSON.stringify({ elements }) });
const status = (s: number, body = "<html>err</html>") => ({ ok: false, status: s, text: async () => body });
const noSleep = async () => {};

let dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(path.join(os.tmpdir(), "overpass-test-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

describe("tiles", () => {
  it("covers the envelope without gaps and clips the last row/column", () => {
    const t = tileGrid({ s: 18.5, w: 72.6, n: 20.25, e: 73.6 }, 0.25);
    expect(t).toHaveLength(7 * 4);
    expect(t[0]).toEqual({ s: 18.5, w: 72.6, n: 18.75, e: 72.85 });
    expect(Math.max(...t.map((x) => x.n))).toBe(20.25);
    expect(Math.max(...t.map((x) => x.e))).toBe(73.6);
    expect(tileGrid({ s: 18.5, w: 72.6, n: 20.25, e: 73.6 }, 0.1)).toHaveLength(18 * 10);
  });
  it("splits a tile into 4 quadrants", () => {
    const q = splitTile({ s: 19, w: 72.8, n: 19.1, e: 72.9 });
    expect(q).toHaveLength(4);
    expect(q[0]).toEqual({ s: 19, w: 72.8, n: 19.05, e: 72.85 });
    expect(q[3]).toEqual({ s: 19.05, w: 72.85, n: 19.1, e: 72.9 });
  });
});

describe("isIncomplete", () => {
  it("flags Overpass runtime-error remarks (partial data)", () => {
    expect(isIncomplete({ elements: [], remark: "runtime error: Query timed out in \"query\" at line 1 after 91 seconds." })).toBe(true);
    expect(isIncomplete({ elements: [] })).toBe(false);
  });
});

describe("OverpassClient", () => {
  it("rotates to the next mirror on failure and returns the first good answer", async () => {
    const calls: string[] = [];
    const c = new OverpassClient({
      endpoints: ["https://a.test/api", "https://b.test/api"],
      sleep: noSleep,
      politeDelayMs: 0,
      fetchImpl: async (url) => {
        calls.push(url);
        return url.includes("a.test") ? status(504) : ok([{ type: "node", id: 1 }]);
      },
    });
    const r = await c.query("q");
    expect(r.elements).toHaveLength(1);
    expect(calls).toEqual(["https://a.test/api", "https://b.test/api"]);
  });

  it("stops using a mirror that answers 406 (blocked) and does not retry it", async () => {
    const calls: string[] = [];
    const c = new OverpassClient({
      endpoints: ["https://blocked.test/api"],
      sleep: noSleep,
      attemptsPerQuery: 4,
      fetchImpl: async (url) => {
        calls.push(url);
        return status(406);
      },
    });
    await expect(c.query("q")).rejects.toThrow(/406/);
    expect(calls).toHaveLength(1);
    expect(c.allBlocked).toBe(true);
  });

  it("does not keep retrying a mirror that hangs (cool-down, then skipped for the run)", async () => {
    const calls: string[] = [];
    const hang = (init: RequestInit) =>
      new Promise<never>((_, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    const c = new OverpassClient({
      endpoints: ["https://hang.test/api", "https://flaky.test/api"],
      sleep: noSleep,
      politeDelayMs: 0,
      requestTimeoutMs: 5,
      attemptsPerQuery: 6,
      fetchImpl: async (url, init) => {
        calls.push(url);
        if (url.includes("hang")) return hang(init);
        return calls.length >= 6 ? ok([]) : status(504);
      },
    });
    await c.query("q");
    expect(calls.filter((u) => u.includes("hang")).length).toBeLessThanOrEqual(2);
    expect(calls.length).toBe(6);
  });

  it("treats a 200 with a runtime-error remark as a failure", async () => {
    const c = new OverpassClient({
      endpoints: ["https://a.test/api"],
      sleep: noSleep,
      attemptsPerQuery: 2,
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ elements: [{ type: "node", id: 1 }], remark: "runtime error: Query timed out" }) }),
    });
    await expect(c.query("q")).rejects.toThrow(/incomplete/);
  });
});

describe("fetchTile", () => {
  it("splits a failing tile into 4, merges the parts and caches the merged result", async () => {
    const dir = tmp();
    let calls = 0;
    const client = new OverpassClient({
      endpoints: ["https://a.test/api"],
      sleep: noSleep,
      politeDelayMs: 0,
      attemptsPerQuery: 1,
      fetchImpl: async (_u, init) => {
        calls++;
        const q = decodeURIComponent(String(init.body));
        // The whole tile is "too big"; quadrants succeed. Element 7 sits on a quadrant edge (returned twice).
        if (q.includes("19,72.8,19.1,72.9")) return status(504);
        return ok([{ type: "node", id: 7 }, { type: "node", id: calls }]);
      },
    });
    const t = { s: 19, w: 72.8, n: 19.1, e: 72.9 };
    const opts = { client, cacheDir: dir, cachePrefix: "x", buildQuery: (b: string) => `bbox ${b}`, maxSplitDepth: 1 };
    const r = await fetchTile(t, opts);
    expect(r.ok).toBe(true);
    expect(r.failedLeaves).toEqual([]);
    expect(r.elements.filter((e) => e.id === 7)).toHaveLength(1);
    expect(calls).toBe(5);
    expect(readdirSync(dir)).toContain(`x_${tileKey(t)}.json`);
    // Re-run resumes from the cache without network.
    const again = await fetchTile(t, opts);
    expect(again.fromCache).toBe(true);
    expect(calls).toBe(5);
  });

  it("reports failed leaves instead of throwing when sub-tiles also fail", async () => {
    const client = new OverpassClient({ endpoints: ["https://a.test/api"], sleep: noSleep, attemptsPerQuery: 1, fetchImpl: async () => status(502) });
    const r = await fetchTile({ s: 19, w: 72.8, n: 19.1, e: 72.9 }, { client, cacheDir: tmp(), cachePrefix: "x", buildQuery: (b) => b, maxSplitDepth: 1 });
    expect(r.ok).toBe(false);
    expect(r.failedLeaves).toHaveLength(4);
  });

  it("pre-splits a known-dense tile without querying it whole", async () => {
    const queried: string[] = [];
    const client = new OverpassClient({
      endpoints: ["https://a.test/api"],
      sleep: noSleep,
      politeDelayMs: 0,
      fetchImpl: async (_u, init) => (queried.push(decodeURIComponent(String(init.body))), ok([{ type: "node", id: queried.length }])),
    });
    const t = { s: 19, w: 72.8, n: 19.2, e: 73 };
    const r = await fetchTile(t, { client, cacheDir: tmp(), cachePrefix: "x", buildQuery: (b) => b, maxSplitDepth: 2, preSplit: (_b, d) => d === 0 });
    expect(r.ok).toBe(true);
    expect(queried).toHaveLength(4);
    expect(queried.some((q) => q.includes("19,72.8,19.2,73"))).toBe(false);
  });

  it("ignores a cached file that holds an incomplete (timed-out) response", async () => {
    const dir = tmp();
    const t = { s: 19, w: 72.8, n: 19.1, e: 72.9 };
    writeFileSync(path.join(dir, `x_${tileKey(t)}.json`), JSON.stringify({ elements: [], remark: "runtime error: Query timed out" }));
    let calls = 0;
    const client = new OverpassClient({ endpoints: ["https://a.test/api"], sleep: noSleep, politeDelayMs: 0, fetchImpl: async () => (calls++, ok([{ type: "node", id: 1 }])) });
    const r = await fetchTile(t, { client, cacheDir: dir, cachePrefix: "x", buildQuery: (b) => b });
    expect(r.fromCache).toBe(false);
    expect(calls).toBe(1);
  });
});
