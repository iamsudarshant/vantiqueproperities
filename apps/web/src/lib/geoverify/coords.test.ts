import { describe, expect, it } from "vitest";
import { extractCoordinates, inMmrEnvelope } from "./coords";

const one = (html: string) => {
  const r = extractCoordinates(html);
  expect(r).toHaveLength(1);
  return r[0];
};

describe("coordinate extraction", () => {
  it("schema.org GeoCoordinates in JSON-LD (both key orders, quoted or not)", () => {
    expect(one(`{"geo":{"@type":"GeoCoordinates","latitude":"19.234146","longitude":"72.990606"}}`)).toMatchObject({ lat: 19.234146, lng: 72.990606, kind: "schema_geo", coarse: false });
    expect(one(`{"geo":{"longitude": 72.990606, "latitude": 19.234146}}`)).toMatchObject({ lat: 19.234146, lng: 72.990606 });
  });
  it("microdata latitude/longitude", () => {
    expect(one(`<span itemprop="geo"><meta itemprop="latitude" content="19.1234"><meta itemprop="longitude" content="72.8456"></span>`)).toMatchObject({ lat: 19.1234, lng: 72.8456, kind: "schema_geo" });
  });
  it("geo meta tags", () => {
    expect(one(`<meta name="geo.position" content="19.0761;72.8775">`)).toMatchObject({ lat: 19.0761, lng: 72.8775, kind: "meta_geo" });
    expect(one(`<meta name="ICBM" content="19.0761, 72.8775">`)).toMatchObject({ lat: 19.0761, lng: 72.8775 });
  });
  it("Google Maps embed pb parameters (!2d lng !3d lat) with HTML entities", () => {
    const html = `<iframe src="https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d3767.9!2d72.9906058!3d19.2341462!2m3!1f0!2f0!3f0&amp;hl=en"></iframe>`;
    expect(one(html)).toMatchObject({ lat: 19.2341462, lng: 72.9906058, kind: "map_embed" });
    expect(one(`!3d19.2341462!4d72.9906058`)).toMatchObject({ lat: 19.2341462, lng: 72.9906058 });
  });
  it("map links: @lat,lng, q=, ll=, center=, query=, daddr=, destination=", () => {
    expect(one(`<a href="https://maps.example/maps/place/X/@19.2341,72.9906,17z">`)).toMatchObject({ lat: 19.2341, lng: 72.9906, kind: "map_link" });
    for (const p of ["q", "ll", "center", "query", "daddr", "destination"]) {
      expect(one(`<a href="https://maps.example/?${p}=19.2341,72.9906">`)).toMatchObject({ lat: 19.2341, lng: 72.9906 });
    }
    expect(one(`<a href="https://maps.example/?api=1&amp;query=19.2341%2C72.9906">`)).toMatchObject({ lat: 19.2341, lng: 72.9906 });
  });
  it("OpenStreetMap embeds and links", () => {
    expect(one(`embed.html?bbox=72.9,19.2,73.0,19.3&marker=19.2341,72.9906`)).toMatchObject({ lat: 19.2341, lng: 72.9906 });
    expect(one(`openstreetmap.org/?mlat=19.2341&mlon=72.9906#map=17/19.2341/72.9906`)).toMatchObject({ lat: 19.2341, lng: 72.9906 });
  });
  it("scripts and data attributes", () => {
    expect(one(`new google.maps.LatLng(19.2341, 72.9906)`)).toMatchObject({ kind: "script" });
    expect(one(`<div data-lat="19.2341" data-lng="72.9906">`)).toMatchObject({ lat: 19.2341, lng: 72.9906 });
    expect(one(`var p = { lat: 19.2341, lng: 72.9906 };`)).toMatchObject({ lat: 19.2341, lng: 72.9906 });
  });
  it("flags coarse coordinates and ignores points outside MMR", () => {
    expect(one(`?q=19.07,72.87`).coarse).toBe(true);
    expect(one(`?q=19.0761,72.8776`).coarse).toBe(true); // 4 decimals
    expect(one(`LatLng(19.07600, 72.87770)`).coarse).toBe(true); // Google's default "Mumbai" centre
    expect(one(`LatLng(19.2341462, 72.9906058)`).coarse).toBe(false);
    expect(extractCoordinates(`?q=28.6139,77.2090`)).toEqual([]); // Delhi
    expect(extractCoordinates(`?q=Lodha+Amara+Thane`)).toEqual([]); // a name, no coordinate
    expect(inMmrEnvelope(19.2, 72.9)).toBe(true);
  });
  it("deduplicates the same point found by several rules", () => {
    expect(extractCoordinates(`!2d72.9906!3d19.2341 and @19.2341,72.9906,15z`)).toHaveLength(1);
  });
});
