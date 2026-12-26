import { describe, expect, it } from "vitest";
import { lineFeature, pointFeature, type InfraRow } from "./infra";

const base: InfraRow = { id: 1, name: "Andheri", status: "operational", expected_year: null, gtype: "POINT", x: "72.84", y: "19.12", g: null, source_ref: "https://www.wikidata.org/wiki/Q1", road_ref: null };

describe("infra GeoJSON mapping", () => {
  it("keeps the point contract {name, status, year, ref}", () => {
    expect(pointFeature(base)).toEqual({
      type: "Feature", id: 1, geometry: { type: "Point", coordinates: [72.84, 19.12] },
      properties: { name: "Andheri", status: "operational", year: null, ref: "https://www.wikidata.org/wiki/Q1" },
    });
  });
  it("never emits a point at 0,0 when coordinates are missing", () => {
    expect(pointFeature({ ...base, x: null, y: null })).toBeNull();
  });
  it("maps highway rows to LineStrings with {name, ref, status}", () => {
    const f = lineFeature({ ...base, gtype: "LINESTRING", x: null, y: null, name: "Mumbai–Pune Expressway", road_ref: "NE4", g: '{"type":"LineString","coordinates":[[73.1,18.9],[73.2,18.8]]}', source_ref: "https://www.openstreetmap.org/way/5" });
    expect(f?.geometry).toEqual({ type: "LineString", coordinates: [[73.1, 18.9], [73.2, 18.8]] });
    expect(f?.properties).toEqual({ name: "Mumbai–Pune Expressway", ref: "NE4", status: "operational", source: "https://www.openstreetmap.org/way/5" });
  });
  it("uses the ref as the name for ref-only roads and treats JSON null as no ref", () => {
    const g = '{"type":"LineString","coordinates":[[73.1,18.9],[73.2,18.8]]}';
    expect(lineFeature({ ...base, gtype: "LINESTRING", name: null, road_ref: "SH42", g })?.properties.name).toBe("SH42");
    expect(lineFeature({ ...base, gtype: "LINESTRING", road_ref: "null", g })?.properties.ref).toBeNull();
    expect(lineFeature({ ...base, gtype: "LINESTRING", g: "not json" })).toBeNull();
  });
});
