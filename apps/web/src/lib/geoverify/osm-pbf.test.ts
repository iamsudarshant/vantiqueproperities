import { describe, expect, it } from "vitest";
import { decodePrimitiveBlock, ProtoReader, type PbfNode, type PbfWay } from "./osm-pbf";

// Tiny protobuf encoder for test fixtures.
const varint = (n: number): number[] => {
  const out: number[] = [];
  while (n >= 128) {
    out.push((n % 128) | 128);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
};
const zz = (n: number) => (n < 0 ? -2 * n - 1 : 2 * n);
const field = (f: number, wire: number) => varint(f * 8 + wire);
const bytes = (f: number, b: number[]) => [...field(f, 2), ...varint(b.length), ...b];
const str = (s: string) => [...Buffer.from(s, "utf8")];
const packed = (f: number, xs: number[], signed = false) => bytes(f, xs.flatMap((x) => varint(signed ? zz(x) : x)));

describe("ProtoReader", () => {
  it("reads large varints and zigzag values exactly", () => {
    const r = new ProtoReader(Uint8Array.from([...varint(13_000_000_123), ...varint(zz(-192_345_678)), ...varint(zz(5))]));
    expect(r.varint()).toBe(13_000_000_123);
    expect(r.svarint()).toBe(-192_345_678);
    expect(r.svarint()).toBe(5);
  });
  it("skips length-delimited fields correctly", () => {
    const r = new ProtoReader(Uint8Array.from([...bytes(1, [1, 2, 3]), ...field(2, 0), 7]));
    const [f, w] = r.key();
    expect([f, w]).toEqual([1, 2]);
    r.skip(w);
    expect(r.key()).toEqual([2, 0]);
    expect(r.varint()).toBe(7);
  });
});

describe("decodePrimitiveBlock", () => {
  it("decodes dense nodes with tags and ways with delta refs", () => {
    const st = bytes(1, [...bytes(1, []), ...bytes(1, str("name")), ...bytes(1, str("Lodha Amara")), ...bytes(1, str("building")), ...bytes(1, str("yes"))]);
    // Two nodes: id 10 (19.2341, 72.9906) tagged, id 12 (19.2342, 72.9907) untagged. Granularity 100 → units of 1e-7°.
    const dense = bytes(2, [
      ...packed(1, [10, 2], true),
      ...packed(8, [192341000, 1000], true),
      ...packed(9, [729906000, 1000], true),
      ...packed(10, [1, 2, 3, 4, 0, 0]),
    ]);
    const way = bytes(3, [...field(1, 0), ...varint(99), ...packed(2, [1]), ...packed(3, [2]), ...packed(8, [10, 2], true)]);
    const block = Uint8Array.from([...st, ...bytes(2, dense), ...bytes(2, way)]);
    const nodes: PbfNode[] = [];
    const ways: PbfWay[] = [];
    decodePrimitiveBlock(block, { node: (n) => nodes.push(n), way: (w) => ways.push(w) });
    expect(nodes).toHaveLength(2);
    expect(nodes[0]).toMatchObject({ id: 10, tags: { name: "Lodha Amara", building: "yes" } });
    expect(nodes[0].lat).toBeCloseTo(19.2341, 7);
    expect(nodes[0].lng).toBeCloseTo(72.9906, 7);
    expect(nodes[1]).toMatchObject({ id: 12, tags: null });
    expect(ways).toEqual([{ id: 99, refs: [10, 12], tags: { name: "Lodha Amara" } }]);
  });
});
