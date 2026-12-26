import { beforeEach, describe, expect, it, vi } from "vitest";
import { _resetNominatimForTests, MMR_VIEWBOX, NOMINATIM_UA, searchPlaces, searchKey } from "./nominatim-search";

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

describe("searchPlaces (Nominatim)", () => {
  beforeEach(() => _resetNominatimForTests());

  it("sends only the search text, India + MMR viewbox, and the VPapp User-Agent", async () => {
    const calls: Array<{ url: URL; init: RequestInit }> = [];
    const fake = vi.fn(async (url: URL | string, init?: RequestInit) => {
      calls.push({ url: new URL(String(url)), init: init ?? {} });
      return ok([{ lat: "19.2030212", lon: "72.8219751", display_name: "Bhoomi Park Road, Malad West, Mumbai, Maharashtra, 400095, India", addresstype: "road", osm_type: "way", osm_id: 42 }]);
    });
    const r = await searchPlaces("  Bhoomi Park Road,  Malad West ", fake as unknown as typeof fetch);
    expect(r).toEqual([{ label: "Bhoomi Park Road, Malad West, Mumbai, Maharashtra, 400095", lat: 19.203021, lng: 72.821975, type: "road", osm: "https://www.openstreetmap.org/way/42" }]);
    const { url, init } = calls[0];
    expect(url.searchParams.get("q")).toBe("Bhoomi Park Road, Malad West");
    expect(url.searchParams.get("countrycodes")).toBe("in");
    expect(url.searchParams.get("viewbox")).toBe(MMR_VIEWBOX);
    expect(url.searchParams.get("bounded")).toBe("1");
    expect([...url.searchParams.keys()].sort()).toEqual(["accept-language", "addressdetails", "bounded", "countrycodes", "format", "limit", "q", "viewbox"]);
    expect((init.headers as Record<string, string>)["User-Agent"]).toBe(NOMINATIM_UA);
    expect(NOMINATIM_UA).toBe("VPapp-geoverify/1.0");
    expect(Object.keys(init.headers as Record<string, string>).sort()).toEqual(["Accept", "User-Agent"]);
  });

  it("caches by normalised text and spaces requests at least 1 s apart", async () => {
    const times: number[] = [];
    const fake = vi.fn(async () => {
      times.push(Date.now());
      return ok([]);
    });
    await searchPlaces("Malad West", fake as unknown as typeof fetch);
    await searchPlaces("malad   west!", fake as unknown as typeof fetch);
    expect(fake).toHaveBeenCalledTimes(1);
    await Promise.all([searchPlaces("Goregaon West", fake as unknown as typeof fetch), searchPlaces("Kandivali East", fake as unknown as typeof fetch)]);
    expect(fake).toHaveBeenCalledTimes(3);
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(1000);
    expect(times[2] - times[1]).toBeGreaterThanOrEqual(1000);
  }, 10_000);

  it("ignores too-short queries without calling the service", async () => {
    const fake = vi.fn();
    expect(await searchPlaces("ab", fake as unknown as typeof fetch)).toEqual([]);
    expect(fake).not.toHaveBeenCalled();
    expect(searchKey(" Malad, West ")).toBe("malad west");
  });
});
