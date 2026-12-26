import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildGeocodeQuery, classifyResult, NominatimClient, scoreResults, type NominatimResult } from "./geocode";

const district = { type: "Polygon" as const, coordinates: [[[72.9, 19.1], [73.1, 19.1], [73.1, 19.3], [72.9, 19.3], [72.9, 19.1]]] };
const r = (o: Partial<NominatimResult>): NominatimResult => ({
  osm_type: "way", osm_id: 1, lat: "19.2", lon: "73.0", display_name: "X", category: "building", type: "apartments", addresstype: "building", place_rank: 30, ...o,
});

describe("buildGeocodeQuery", () => {
  it("adds pincode, state and country when missing", () => {
    expect(buildGeocodeQuery("Plot 5, LBS Marg, Thane West,", "400601")).toBe("Plot 5, LBS Marg, Thane West, 400601, Maharashtra, India");
    expect(buildGeocodeQuery("Sector 12, Kharghar 410210, Maharashtra, India", "410210")).toBe("Sector 12, Kharghar 410210, Maharashtra, India");
  });
});

describe("classifyResult", () => {
  it("ranks building > estate > street and drops localities", () => {
    expect(classifyResult(r({}))).toBe("building");
    expect(classifyResult(r({ category: "place", type: "house", addresstype: "place", place_rank: 30 }))).toBe("building");
    expect(classifyResult(r({ category: "landuse", type: "residential", addresstype: "residential", place_rank: 28 }))).toBe("estate");
    expect(classifyResult(r({ category: "highway", type: "secondary", addresstype: "road", place_rank: 26 }))).toBe("street");
    expect(classifyResult(r({ category: "place", type: "suburb", addresstype: "suburb", place_rank: 19 }))).toBeNull();
    expect(classifyResult(r({ category: "boundary", type: "administrative", addresstype: "city", place_rank: 16 }))).toBeNull();
    expect(classifyResult(r({ category: "place", type: "postcode", addresstype: "postcode", place_rank: 21 }))).toBeNull();
    expect(classifyResult(r({ category: "place", type: "neighbourhood", addresstype: "neighbourhood", place_rank: 22 }))).toBeNull();
  });
});

describe("scoreResults", () => {
  const ctx = { query: "q", pincode: "400601", districtPolygon: district };

  it("accepts in-district building results with an OSM source URL", () => {
    const [c] = scoreResults([r({ address: { postcode: "400601" } })], ctx);
    expect(c).toMatchObject({ lat: 19.2, lng: 73, score: 0.8, tier: "building", sourceRef: "https://www.openstreetmap.org/way/1" });
    expect(c.evidence).toMatchObject({ postcodeMatch: true, insideDistrict: true, osmName: "X" });
  });

  it("caps scores below the bulk-approve threshold (0.85)", () => {
    for (const c of scoreResults([r({ address: { postcode: "400601" } })], ctx)) expect(c.score).toBeLessThan(0.85);
  });

  it("drops results outside the district, outside MMR, or locality-only", () => {
    expect(scoreResults([r({ lat: "19.2", lon: "73.5" })], ctx)).toEqual([]);
    expect(scoreResults([r({ lat: "21.0", lon: "73.0" })], ctx)).toEqual([]);
    expect(scoreResults([r({ category: "place", type: "suburb", addresstype: "suburb", place_rank: 19 })], ctx)).toEqual([]);
  });

  it("accepts nothing when the district boundary is unknown", () => {
    expect(scoreResults([r({})], { ...ctx, districtPolygon: null })).toEqual([]);
  });

  it("penalises a postcode mismatch and multiple hits; orders by score", () => {
    const out = scoreResults(
      [r({ osm_id: 2, category: "highway", type: "secondary", addresstype: "road", place_rank: 26 }), r({ osm_id: 3, address: { postcode: "400602" } })],
      ctx,
    );
    expect(out.map((c) => [c.sourceRef.split("/").pop(), c.score])).toEqual([["3", 0.5], ["2", 0.45]]);
  });
});

describe("NominatimClient", () => {
  it("sends countrycodes=in, waits ≥ 1 s between requests and caches responses on disk", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "geo-"));
    try {
      let t = 0;
      const calls: { url: string; at: number }[] = [];
      const client = new NominatimClient(dir, {
        fetchImpl: (async (url: string) => {
          calls.push({ url, at: t });
          return new Response(JSON.stringify([r({})]), { status: 200, headers: { "content-type": "application/json" } });
        }) as unknown as typeof fetch,
        sleep: async (ms) => { t += ms; },
        now: () => t,
      });
      await client.search("A, Thane");
      await client.search("B, Thane");
      await client.search("A, Thane"); // cached
      expect(calls).toHaveLength(2);
      expect(calls[0].url).toContain("countrycodes=in");
      expect(calls[1].at - calls[0].at).toBeGreaterThanOrEqual(1000);
      expect(client.cacheHits).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
