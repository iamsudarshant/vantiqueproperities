/** Viewport ("Search as I move the map"), location cascade and short-address helpers (owner requests 2026-11-18). */
import { describe, expect, it } from "vitest";
import { formatShortAddress, pincodeLabel } from "./address";
import {
  bboxContains, bboxToString, cascadePatch, filtersToParams, padBbox, parseBbox, parseFilters, pointsInBbox, sameView, VIEW_MAX_SPAN, type Bbox,
} from "./filters";

describe("map viewport (bbox) helpers", () => {
  const mumbai: Bbox = [72.8, 19.0, 73.0, 19.3];

  it("parses a view up to 4 degrees, keeps the 1.5-degree bbox limit for neighbour maps", () => {
    const whole = "71.8,17.8,74.4,21.0"; // the main map's maxBounds
    expect(parseBbox(whole)).toBeNull();
    expect(parseBbox(whole, VIEW_MAX_SPAN)).toEqual([71.8, 17.8, 74.4, 21.0]);
    expect(parseFilters(new URLSearchParams(`view=${whole}`)).view).toEqual([71.8, 17.8, 74.4, 21.0]);
    expect(parseFilters(new URLSearchParams("view=70,15,75,22")).view).toBeNull(); // too large
    expect(parseFilters(new URLSearchParams("view=73,19,72,20")).view).toBeNull(); // inverted
    expect(parseFilters(new URLSearchParams("view=a,b,c,d")).view).toBeNull();
  });

  it("round-trips the view in the URL with 5 decimals", () => {
    const f = parseFilters(new URLSearchParams("view=72.8123456,19.1,72.9,19.2"));
    expect(filtersToParams(f).get("view")).toBe("72.81235,19.10000,72.90000,19.20000");
    expect(bboxToString(mumbai)).toBe("72.80000,19.00000,73.00000,19.30000");
  });

  it("keeps only the points inside the box (edges included)", () => {
    const pts = [
      { id: 1, lng: 72.85, lat: 19.1 }, // inside
      { id: 2, lng: 72.8, lat: 19.3 }, // on the corner
      { id: 3, lng: 72.79, lat: 19.1 }, // west of the box
      { id: 4, lng: 72.9, lat: 19.31 }, // north of the box
    ];
    expect(pointsInBbox(pts, mumbai).map((p) => p.id)).toEqual([1, 2]);
  });

  it("pads a box and clamps it to the map limits", () => {
    padBbox(mumbai, 0.5).forEach((x, i) => expect(x).toBeCloseTo([72.7, 18.85, 73.1, 19.45][i], 9));
    const clamped = padBbox([71.9, 17.9, 72.5, 18.5], 1, [71.8, 17.8, 74.4, 21.0]);
    expect(clamped[0]).toBe(71.8);
    expect(clamped[1]).toBe(17.8);
    expect(clamped[2]).toBeCloseTo(73.1);
  });

  it("knows when a loaded box still covers the view", () => {
    const loaded = padBbox(mumbai, 0.5);
    expect(bboxContains(loaded, mumbai)).toBe(true);
    expect(bboxContains(loaded, [72.9, 19.1, 73.2, 19.2])).toBe(false);
  });

  it("treats tiny pans as the same view (no list refetch)", () => {
    expect(sameView(mumbai, [72.801, 19.001, 73.001, 19.301])).toBe(true);
    expect(sameView(mumbai, [72.85, 19.0, 73.05, 19.3])).toBe(false);
    expect(sameView(null, mumbai)).toBe(false);
    expect(sameView(null, null)).toBe(true);
  });
});

describe("location cascade: District → Taluka → Locality → Village", () => {
  it("clears every level below the changed one", () => {
    expect(cascadePatch("district", "thane")).toEqual({ district: "thane", taluka: null, locality: null, village: null });
    expect(cascadePatch("taluka", "borivali")).toEqual({ taluka: "borivali", locality: null, village: null });
    expect(cascadePatch("locality", "400064")).toEqual({ locality: "400064", village: null });
    expect(cascadePatch("village", "Malvani")).toEqual({ village: "Malvani" });
    expect(cascadePatch("taluka", "")).toEqual({ taluka: null, locality: null, village: null });
  });

  it("validates locality (6-digit PIN) and village values from the URL", () => {
    const f = parseFilters(new URLSearchParams("district=mumbai-suburban&taluka=borivali&locality=400064&village=Pahadi-Goregaon"));
    expect([f.district, f.taluka, f.locality, f.village]).toEqual(["mumbai-suburban", "borivali", "400064", "Pahadi-Goregaon"]);
    expect(parseFilters(new URLSearchParams("locality=40006")).locality).toBeNull();
    expect(parseFilters(new URLSearchParams("locality=040006")).locality).toBeNull();
    expect(parseFilters(new URLSearchParams("village=x';drop table")).village).toBeNull();
    expect(parseFilters(new URLSearchParams("village=%20Malvani%20%20West ")).village).toBe("Malvani West");
    expect(filtersToParams(f).toString()).toBe("district=mumbai-suburban&taluka=borivali&locality=400064&village=Pahadi-Goregaon");
  });
});

describe("short address (search suggestions)", () => {
  it("is locality + suburb with side, without city or pincode", () => {
    expect(formatShortAddress({
      rera: { street: "BHOOMI PARK ROAD", locality: "MALAD WEST", village: "Borivali", taluka: "Borivali", district: "Mumbai Suburban", pincode: "400095" },
    })).toBe("Bhoomi Park Road, Malad West");
  });
  it("keeps the last two place parts of a long address", () => {
    expect(formatShortAddress({ rera: { street: "Plot 5, Jankalyan Nagar", locality: "Malad (W)", pincode: "400095" } })).toBe("Jankalyan Nagar, Malad West");
  });
  it("uses projects.address without the state and pincode", () => {
    expect(formatShortAddress({ address: "Sector 2, Vashi, Maharashtra, 400703", pincode: "400703" })).toBe("Sector 2, Vashi");
    expect(formatShortAddress({ address: "Khar, Mumbai, Maharashtra, 400052" })).toBe("Khar");
  });
  it("falls back to the suburb of a known pincode, else the taluka", () => {
    expect(formatShortAddress({ taluka: "Borivali", district: "Mumbai Suburban", pincode: "400064" })).toBe("Malad West");
    expect(formatShortAddress({ taluka: "Panvel", district: "Raigad", pincode: "410206" })).toBe("Panvel");
  });
  it("is null when nothing but a pincode is known", () => {
    expect(formatShortAddress({ pincode: "400601" })).toBeNull();
    expect(formatShortAddress({})).toBeNull();
  });
});

describe("locality (PIN code area) labels", () => {
  it("names curated pincodes and never guesses the rest", () => {
    expect(pincodeLabel("400064")).toBe("Malad West · 400064");
    expect(pincodeLabel("400066")).toBe("Borivali East · 400066");
    expect(pincodeLabel("400703")).toBe("PIN 400703");
    expect(pincodeLabel("400703", "VASHI")).toBe("Vashi · 400703");
  });
});
