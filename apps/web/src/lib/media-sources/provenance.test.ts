import { describe, expect, it } from "vitest";
import { readCapped } from "./client";
import { developerYoutube, onSiteHost, type SourceEnv } from "./sources";
import type { ProjectCtx } from "./types";

/** A chunked response (no Content-Length) that would be `chunks * size` bytes. */
function chunked(chunks: number, size: number): { res: Response; pulled: () => number } {
  let n = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (n >= chunks) return c.close();
      n++;
      c.enqueue(new Uint8Array(size));
    },
  });
  return { res: new Response(body), pulled: () => n };
}

describe("readCapped (review 2026-11-24)", () => {
  it("stops reading an unknown-length body as soon as it passes the cap", async () => {
    const big = chunked(1000, 64 * 1024); // would be 64 MB
    expect(await readCapped(big.res, 256 * 1024)).toBeNull();
    expect(big.pulled()).toBeLessThan(10);
  });
  it("returns a body within the cap, and refuses early on a large Content-Length", async () => {
    const small = chunked(3, 1000);
    expect((await readCapped(small.res, 10_000))?.length).toBe(3000);
    expect(await readCapped(new Response("x".repeat(10), { headers: { "content-length": "999999" } }), 100)).toBeNull();
  });
});

describe("media provenance (review 2026-11-24)", () => {
  it("an image is the developer's own only on its site host or a subdomain of it", () => {
    expect(onSiteHost("example-dev.com", "example-dev.com")).toBe(true);
    expect(onSiteHost("cdn.example-dev.com", "www.example-dev.com")).toBe(true);
    expect(onSiteHost("images.stock.example", "example-dev.com")).toBe(false);
    expect(onSiteHost("notexample-dev.com", "example-dev.com")).toBe(false);
  });
  it("a YouTube video known only from an OSM image tag is refused, never proposed as official_builder", async () => {
    const p: ProjectCtx = {
      id: 1, name: "X", developerId: 2, lat: 19, lng: 72.8, locationStatus: "verified", pages: [],
      osm: [{ ref: "way/123", type: "way", id: 123, score: 0.9 }], wikidata: [], brochures: [], publicImages: 0,
    };
    const env = { osmTags: new Map([["way/123", { image: "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg" }]]), pageCache: new Map(), maxPerProject: 5 } as unknown as SourceEnv;
    const out = await developerYoutube(p, env);
    expect(out.drafts).toEqual([]);
    expect(out.refused).toHaveLength(1);
    expect(out.refused[0]).toMatchObject({ matchBasis: "osm_element_image_tag", reason: expect.stringMatching(/channel owner not established/) });
  });
});
