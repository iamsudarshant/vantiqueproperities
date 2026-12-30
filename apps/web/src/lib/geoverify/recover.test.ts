import { describe, expect, it } from "vitest";
import { metresOffshore } from "../geo/coast";
import { AddressIndex, asMinutes, Land, readings, usefulDecimals } from "./recover";

describe("readings", () => {
  it("reads degrees-minutes-seconds typed with the dots in the wrong place (K L Valeria, P51800050591)", () => {
    const r = readings("19.051026000000000", "72.493929000000000").find((x) => x.how === "dms")!;
    expect(r.lat).toBeCloseTo(19.086183, 5);
    expect(r.lng).toBeCloseTo(72.827581, 5);
    expect(metresOffshore(r.lat, r.lng)).toBe(0);
  });
  it("puts the filed reading first and finds swapped pairs", () => {
    expect(readings("19.123456", "72.912345")[0]).toMatchObject({ how: "as filed", lat: 19.123456 });
    expect(readings("72.912345", "19.123456")[0]).toMatchObject({ how: "swapped", lat: 19.123456 });
  });
  it("finds nothing in blanks and zeros", () => {
    for (const [a, b] of [["0", "0"], ["", ""], [null, null], ["abc", "72.9"]]) expect(readings(a, b)).toEqual([]);
  });
  it("rejects 60 or more minutes or seconds", () => {
    expect(asMinutes("19.601000", "dms")).toBeNull();
    expect(asMinutes("19.106100", "dms")).toBeNull();
  });
  it("counts decimals that carry information", () => {
    expect([usefulDecimals("19.000000000"), usefulDecimals("19.05"), usefulDecimals("19.123456")]).toEqual([0, 2, 6]);
  });
});

describe("sea", () => {
  it("Land: the left of a coastline is land", () => {
    const land = new Land([[[19.2, 72.8], [19.0, 72.8]]]); // drawn southwards: land to the east
    expect(land.seaM({ lat: 19.1, lng: 72.81 })).toBe(0);
    expect(land.seaM({ lat: 19.1, lng: 72.79 })).toBeGreaterThan(900);
  });
  it("metresOffshore: the reported pins are in the sea, shore towns are not", () => {
    expect(metresOffshore(19.051026, 72.493929)).toBeGreaterThan(25_000);
    expect(metresOffshore(19, 72)).toBeGreaterThan(75_000);
    for (const [a, b] of [[19.0989, 72.8265], [18.9067, 72.8147], [19.1351, 72.8146], [19.3300, 72.8150], [18.9486, 72.7990], [19.4559, 72.7640]]) expect(metresOffshore(a, b)).toBe(0);
  });
});

describe("AddressIndex", () => {
  const ref = { roads: [{ names: ["Turel Pakhadi Road"], line: [[19.186, 72.844], [19.187, 72.845]] as [number, number][] }], pois: [], places: [{ names: ["Malad West"], lat: 19.185, lng: 72.84 }] };
  it("finds a street written with abbreviations", () => {
    const h = new AddressIndex({ lat: 19.186, lng: 72.843 }, 3000, ref).hits({ site: ["Turel Pakhadi Rd., Zakeria Lane"], boundaries: [] });
    expect(h).toMatchObject([{ by: "street", name: "TUREL PAKHADI ROAD" }]);
  });
  it("ignores generic words", () => {
    expect(new AddressIndex({ lat: 19.186, lng: 72.843 }, 3000, ref).hits({ site: ["Main Road, Plot no 5"], boundaries: ["Road", "Nala"] })).toEqual([]);
  });
});
