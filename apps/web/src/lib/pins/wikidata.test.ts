import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { indexFeatures, matchProject } from "../geo/osm-match";
import { buildingsQuery, fetchSparql, isCoarseCoordinate, parseBuildings, type SparqlJson } from "./wikidata";

const json: SparqlJson = {
  results: {
    bindings: [
      {
        item: { value: "http://www.wikidata.org/entity/Q123" },
        itemLabel: { value: "Three Sixty West Tower A" },
        coord: { value: "Point(72.8251 19.0049)" },
        alts: { value: "360 West A|Three Sixty West" },
        devs: { value: "Oasis Realty" },
        postcode: { value: "400 018" },
      },
      { item: { value: "http://www.wikidata.org/entity/Q999" }, itemLabel: { value: "Q999" }, coord: { value: "Point(72.8 19.0)" } },
      { item: { value: "http://www.wikidata.org/entity/Q5" }, itemLabel: { value: "No coords" } },
    ],
  },
};

describe("buildingsQuery", () => {
  it("covers the MMR box and the requested classes", () => {
    const q = buildingsQuery();
    expect(q).toContain('"Point(72.6 18.5)"');
    expect(q).toContain('"Point(73.6 20.25)"');
    for (const c of ["Q41176", "Q11755880", "Q11303", "Q13402009"]) expect(q).toContain(`wd:${c}`);
  });
});

describe("parseBuildings", () => {
  it("keeps labelled items with coordinates", () => {
    const fs = parseBuildings(json);
    expect(fs).toHaveLength(1);
    expect(fs[0]).toMatchObject({ name: "Three Sixty West Tower A", lat: 19.0049, lng: 72.8251, postcode: "400018", ref: "https://www.wikidata.org/wiki/Q123" });
    expect(fs[0].developerNames).toEqual(["Oasis Realty"]);
  });

  it("feeds the shared matcher with a developer bonus", () => {
    const sq = { type: "Polygon" as const, coordinates: [[[72.8, 18.9], [72.9, 18.9], [72.9, 19.1], [72.8, 19.1], [72.8, 18.9]]] };
    const idx = indexFeatures(parseBuildings(json));
    const [c] = matchProject({ projectId: 1, name: "THREE SIXTY WEST - TOWER A", pincode: "400018", districtPolygon: sq, developerName: "OASIS REALTY PVT LTD" }, idx);
    expect(c.sourceRef).toBe("https://www.wikidata.org/wiki/Q123");
    expect(c.evidence.developerMatch).toBe(true);
    expect(c.evidence.postcodeMatch).toBe(true);
    expect(c.score).toBe(1);
  });
});

describe("isCoarseCoordinate", () => {
  it("rejects arc-minute and 2-decimal coordinates", () => {
    expect(isCoarseCoordinate(19.0167, 72.8167)).toBe(true); // 19°01′, 72°49′
    expect(isCoarseCoordinate(19.02, 72.84)).toBe(true);
    expect(isCoarseCoordinate(19.02514, 72.84154)).toBe(false);
    expect(isCoarseCoordinate(18.978, 72.835)).toBe(false);
  });
});

describe("fetchSparql", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "wd-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("retries on 5xx, then caches", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return calls === 1 ? new Response("busy", { status: 503 }) : new Response(JSON.stringify(json), { status: 200 });
    }) as unknown as typeof fetch;
    const file = path.join(dir, "q.json");
    const a = await fetchSparql("Q", { cacheFile: file, fetchImpl, sleep: async () => {} });
    expect(a.fromCache).toBe(false);
    expect(calls).toBe(2);
    const b = await fetchSparql("Q", { cacheFile: file, fetchImpl, sleep: async () => {} });
    expect(b.fromCache).toBe(true);
    expect(calls).toBe(2);
  });
});
