import { describe, expect, it } from "vitest";
import { centres, composeAddress, istToUtcSql, metres, parseGeotag, scoreGeotag } from "./maharera-details";

describe("maharera export mapping", () => {
  it("reads geotags; 0,0, blanks and points outside MMR are not locations; swapped pairs are fixed", () => {
    expect(parseGeotag("19.123456", "72.912345")).toMatchObject({ lat: 19.123456, lng: 72.912345, swapped: false, decimals: 6 });
    expect(parseGeotag("72.912345", "19.123456")).toMatchObject({ lat: 19.123456, lng: 72.912345, swapped: true });
    for (const [a, b] of [["0", "0"], [null, null], ["", ""], ["28.61", "77.20"], ["19.1", "71.9"]]) expect(parseGeotag(a, b)).toBeNull();
  });
  it("scores a geotag by distance from its PIN code, then its taluka", () => {
    const at = { lat: 19.1, lng: 72.9 };
    const north = (km: number) => ({ lat: 19.1 + km / 111.2, lng: 72.9 });
    const pin = { ...at, n: 5 };
    expect(scoreGeotag(north(1), pin, undefined)).toMatchObject({ score: 0.9, basis: "pincode" });
    expect(scoreGeotag(north(3), pin, undefined)?.score).toBe(0.78);
    expect(scoreGeotag(north(6), pin, undefined)?.score).toBe(0.6);
    expect(scoreGeotag(north(12), pin, undefined)).toBeNull();
    // A PIN centre from under 3 points is not trusted.
    expect(scoreGeotag(north(10), { ...at, n: 2 }, { ...at, n: 9 })).toMatchObject({ score: 0.72, basis: "taluka" });
    expect(scoreGeotag(north(40), undefined, { ...at, n: 9 })).toBeNull();
    expect(scoreGeotag(at, undefined, undefined)).toMatchObject({ score: 0.55, basis: "none" });
  });
  it("finds a centre per key and measures metres", () => {
    const c = centres([{ lat: 19, lng: 72.9, key: "a" }, { lat: 19.02, lng: 72.9, key: "a" }, { lat: 19.01, lng: 72.9, key: "a" }, { lat: 19, lng: 73, key: null }]);
    expect(c.size).toBe(1);
    expect(c.get("a")).toMatchObject({ n: 3 });
    expect(Math.round(metres({ lat: 19, lng: 72.9 }, { lat: 19.01, lng: 72.9 }) / 10)).toBe(111);
  });
  it("converts IST times and builds an address without repeats", () => {
    expect(istToUtcSql("2026-12-24T05:00:00")).toBe("2026-12-23 23:30:00");
    expect(istToUtcSql("nonsense")).toBeNull();
    expect(composeAddress(["LBS Road", " Mulund West,", "mulund west", null], "400080")).toBe("LBS Road, Mulund West 400080");
    expect(composeAddress(["Only one"], "400080")).toBeNull();
  });
});
