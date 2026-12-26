import { describe, expect, it } from "vitest";
import { lineWkt, mergeWays, simplify, type OsmWay } from "./lines";

const way = (id: number, nodes: number[], tags: Partial<OsmWay["tags"]> = {}): OsmWay => ({
  id,
  nodes,
  coords: nodes.map((n) => [72 + n / 1000, 19] as [number, number]),
  tags: { highway: "trunk", name: "Eastern Express Highway", ref: "NH48", ...tags },
});

describe("simplify", () => {
  it("drops collinear points and keeps corners", () => {
    const line: Array<[number, number]> = [[72, 19], [72.001, 19], [72.002, 19], [72.002, 19.001], [72.002, 19.002]];
    expect(simplify(line, 0.00001)).toEqual([[72, 19], [72.002, 19], [72.002, 19.002]]);
  });
  it("keeps 2-point lines", () => {
    expect(simplify([[72, 19], [73, 19]], 1)).toEqual([[72, 19], [73, 19]]);
  });
});

describe("mergeWays", () => {
  it("chains consecutive ways of the same road, reversing where needed", () => {
    const merged = mergeWays([way(1, [1, 2, 3]), way(2, [5, 4, 3]), way(3, [5, 6])]);
    expect(merged).toHaveLength(1);
    expect(merged[0].wayIds.sort()).toEqual([1, 2, 3]);
    expect(merged[0].coords).toHaveLength(6);
  });
  it("does not merge different roads or refs", () => {
    const merged = mergeWays([way(1, [1, 2]), way(2, [2, 3], { ref: "NH160" }), way(3, [3, 4], { name: "Other Road" })]);
    expect(merged).toHaveLength(3);
  });
  it("stops at ambiguous junctions where 3 ways of the group meet", () => {
    const merged = mergeWays([way(1, [1, 2]), way(2, [2, 3]), way(3, [2, 4])]);
    expect(merged).toHaveLength(3);
  });
  it("handles closed loops without hanging", () => {
    const merged = mergeWays([way(1, [1, 2]), way(2, [2, 3]), way(3, [3, 1])]);
    expect(merged).toHaveLength(1);
    expect(merged[0].wayIds).toHaveLength(3);
  });
});

describe("lineWkt", () => {
  it("formats lon/lat pairs, rounds to 6 decimals and dedupes repeated points", () => {
    expect(lineWkt([[72.12345678, 19], [72.12345678, 19], [72.2, 19.1]])).toBe("LINESTRING(72.123457 19,72.2 19.1)");
  });
  it("rejects degenerate or non-finite input", () => {
    expect(lineWkt([[72, 19], [72, 19]])).toBeNull();
    expect(lineWkt([[NaN, 19], [72, 19]])).toBeNull();
  });
});
