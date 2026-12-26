/**
 * Minimal, dependency-free reader for OpenStreetMap PBF extracts (https://wiki.openstreetmap.org/wiki/PBF_Format).
 *
 * Used with a Geofabrik regional extract (download.geofabrik.de, ODbL). This is the route the Nominatim usage
 * policy itself recommends for complete data sets ("get it from the OSM planet or an extract"), so name matching
 * over all of MMR needs neither Overpass (mirrors mostly down) nor systematic Nominatim queries.
 *
 * Only what the pin pipeline needs is decoded: dense/plain nodes, ways and relations with their tags.
 * zlib and raw blobs are supported (Geofabrik uses zlib). Callers pick which primitive kinds to decode per pass,
 * so a pass over ways skips the node groups without decoding them.
 */
import { openSync, readSync, closeSync, fstatSync } from "node:fs";
import { inflateSync } from "node:zlib";

/* ---------------------------------------------------------------------------------------------- */
/* Protobuf wire format                                                                            */
/* ---------------------------------------------------------------------------------------------- */

export class ProtoReader {
  pos: number;
  constructor(
    readonly buf: Uint8Array,
    start = 0,
    readonly end = buf.length,
  ) {
    this.pos = start;
  }
  get done(): boolean {
    return this.pos >= this.end;
  }
  /** Unsigned varint as a JS number (exact up to 2^53, enough for OSM ids and coordinates). */
  varint(): number {
    let result = 0;
    let mul = 1;
    for (;;) {
      const b = this.buf[this.pos++];
      result += (b & 0x7f) * mul;
      if (b < 0x80) return result;
      mul *= 128;
      if (this.pos > this.end) throw new Error("varint past end of buffer");
    }
  }
  /** Zigzag-decoded signed varint (sint32/sint64). */
  svarint(): number {
    const n = this.varint();
    return n % 2 === 1 ? -(n + 1) / 2 : n / 2;
  }
  /** Field key → [fieldNumber, wireType]. */
  key(): [number, number] {
    const k = this.varint();
    return [Math.floor(k / 8), k % 8];
  }
  bytes(): [number, number] {
    const len = this.varint();
    const s = this.pos;
    this.pos += len;
    return [s, s + len];
  }
  skip(wire: number): void {
    if (wire === 0) this.varint();
    else if (wire === 1) this.pos += 8;
    else if (wire === 2) {
      const len = this.varint(); // read first: `this.pos += this.varint()` would use the pre-call position
      this.pos += len;
    }
    else if (wire === 5) this.pos += 4;
    else throw new Error(`unsupported wire type ${wire}`);
  }
  /** Packed repeated varints (optionally zigzag) inside [s, e). */
  packed(s: number, e: number, signed: boolean): number[] {
    const r = new ProtoReader(this.buf, s, e);
    const out: number[] = [];
    while (!r.done) out.push(signed ? r.svarint() : r.varint());
    return out;
  }
}

const utf8 = new TextDecoder("utf-8");

/* ---------------------------------------------------------------------------------------------- */
/* OSM primitives                                                                                  */
/* ---------------------------------------------------------------------------------------------- */

export type Tags = Record<string, string>;
export type PbfNode = { id: number; lat: number; lng: number; tags: Tags | null };
export type PbfWay = { id: number; refs: number[]; tags: Tags };
export type PbfMember = { type: "node" | "way" | "relation"; ref: number; role: string };
export type PbfRelation = { id: number; members: PbfMember[]; tags: Tags };

export type BlockVisitor = {
  /** Called for every node (dense or plain). `tags` is null for untagged nodes (most of them). */
  node?: (n: PbfNode) => void;
  way?: (w: PbfWay) => void;
  relation?: (r: PbfRelation) => void;
};

function tagsFrom(keys: number[], vals: number[], st: string[]): Tags {
  const t: Tags = {};
  for (let i = 0; i < keys.length; i++) t[st[keys[i]]] = st[vals[i]];
  return t;
}

/** Decode one PrimitiveBlock (already inflated) and call the visitor for the requested kinds. */
export function decodePrimitiveBlock(buf: Uint8Array, v: BlockVisitor): void {
  const r = new ProtoReader(buf);
  const strings: string[] = [];
  const groups: Array<[number, number]> = [];
  let granularity = 100, latOff = 0, lonOff = 0;
  while (!r.done) {
    const [f, w] = r.key();
    if (f === 1 && w === 2) {
      const [s, e] = r.bytes();
      const st = new ProtoReader(buf, s, e);
      while (!st.done) {
        const [sf, sw] = st.key();
        if (sf === 1 && sw === 2) {
          const [a, b] = st.bytes();
          strings.push(utf8.decode(buf.subarray(a, b)));
        } else st.skip(sw);
      }
    } else if (f === 2 && w === 2) groups.push(r.bytes());
    else if (f === 17 && w === 0) granularity = r.varint();
    else if (f === 19 && w === 0) latOff = r.varint(); // int64 lat_offset (0 in practice)
    else if (f === 20 && w === 0) lonOff = r.varint();
    else r.skip(w);
  }
  const coord = (off: number, x: number) => 1e-9 * (off + granularity * x);

  for (const [gs, ge] of groups) {
    const g = new ProtoReader(buf, gs, ge);
    while (!g.done) {
      const [f, w] = g.key();
      if (f === 2 && w === 2 && v.node) {
        const [s, e] = g.bytes();
        decodeDense(buf, s, e, strings, (id, lat, lng, tags) => v.node!({ id, lat: coord(latOff, lat), lng: coord(lonOff, lng), tags }));
      } else if (f === 1 && w === 2 && v.node) {
        const [s, e] = g.bytes();
        const n = new ProtoReader(buf, s, e);
        let id = 0, lat = 0, lng = 0;
        let keys: number[] = [], vals: number[] = [];
        while (!n.done) {
          const [nf, nw] = n.key();
          if (nf === 1) id = n.svarint();
          else if (nf === 2 && nw === 2) keys = n.packed(...n.bytes(), false);
          else if (nf === 3 && nw === 2) vals = n.packed(...n.bytes(), false);
          else if (nf === 8) lat = n.svarint();
          else if (nf === 9) lng = n.svarint();
          else n.skip(nw);
        }
        v.node({ id, lat: coord(latOff, lat), lng: coord(lonOff, lng), tags: keys.length ? tagsFrom(keys, vals, strings) : null });
      } else if (f === 3 && w === 2 && v.way) {
        const [s, e] = g.bytes();
        const x = new ProtoReader(buf, s, e);
        let id = 0;
        let keys: number[] = [], vals: number[] = [], refs: number[] = [];
        while (!x.done) {
          const [xf, xw] = x.key();
          if (xf === 1) id = x.varint();
          else if (xf === 2 && xw === 2) keys = x.packed(...x.bytes(), false);
          else if (xf === 3 && xw === 2) vals = x.packed(...x.bytes(), false);
          else if (xf === 8 && xw === 2) {
            const d = x.packed(...x.bytes(), true);
            let acc = 0;
            refs = d.map((dv) => (acc += dv));
          } else x.skip(xw);
        }
        v.way({ id, refs, tags: tagsFrom(keys, vals, strings) });
      } else if (f === 4 && w === 2 && v.relation) {
        const [s, e] = g.bytes();
        const x = new ProtoReader(buf, s, e);
        let id = 0;
        let keys: number[] = [], vals: number[] = [], roles: number[] = [], mem: number[] = [], types: number[] = [];
        while (!x.done) {
          const [xf, xw] = x.key();
          if (xf === 1) id = x.varint();
          else if (xf === 2 && xw === 2) keys = x.packed(...x.bytes(), false);
          else if (xf === 3 && xw === 2) vals = x.packed(...x.bytes(), false);
          else if (xf === 8 && xw === 2) roles = x.packed(...x.bytes(), false);
          else if (xf === 9 && xw === 2) {
            let acc = 0;
            mem = x.packed(...x.bytes(), true).map((dv) => (acc += dv));
          } else if (xf === 10 && xw === 2) types = x.packed(...x.bytes(), false);
          else x.skip(xw);
        }
        const T = ["node", "way", "relation"] as const;
        v.relation({ id, tags: tagsFrom(keys, vals, strings), members: mem.map((ref, i) => ({ ref, type: T[types[i]] ?? "node", role: strings[roles[i]] ?? "" })) });
      } else g.skip(w);
    }
  }
}

function decodeDense(
  buf: Uint8Array,
  s: number,
  e: number,
  strings: string[],
  emit: (id: number, lat: number, lng: number, tags: Tags | null) => void,
): void {
  const r = new ProtoReader(buf, s, e);
  let ids: number[] = [], lats: number[] = [], lngs: number[] = [], kv: number[] = [];
  while (!r.done) {
    const [f, w] = r.key();
    if (f === 1 && w === 2) ids = r.packed(...r.bytes(), true);
    else if (f === 8 && w === 2) lats = r.packed(...r.bytes(), true);
    else if (f === 9 && w === 2) lngs = r.packed(...r.bytes(), true);
    else if (f === 10 && w === 2) kv = r.packed(...r.bytes(), false);
    else r.skip(w);
  }
  let id = 0, lat = 0, lng = 0, k = 0;
  for (let i = 0; i < ids.length; i++) {
    id += ids[i];
    lat += lats[i];
    lng += lngs[i];
    let tags: Tags | null = null;
    if (kv.length) {
      while (k < kv.length && kv[k] !== 0) {
        (tags ??= {})[strings[kv[k]]] = strings[kv[k + 1]];
        k += 2;
      }
      k++; // the 0 delimiter
    }
    emit(id, lat, lng, tags);
  }
}

/* ---------------------------------------------------------------------------------------------- */
/* File / blob framing                                                                             */
/* ---------------------------------------------------------------------------------------------- */

function decodeBlob(buf: Uint8Array): Uint8Array {
  const r = new ProtoReader(buf);
  while (!r.done) {
    const [f, w] = r.key();
    if (f === 1 && w === 2) {
      const [s, e] = r.bytes();
      return buf.subarray(s, e);
    }
    if (f === 3 && w === 2) {
      const [s, e] = r.bytes();
      return inflateSync(buf.subarray(s, e));
    }
    if (f >= 4 && f <= 7) throw new Error("Unsupported PBF compression (only zlib/raw); use a Geofabrik .osm.pbf");
    r.skip(w);
  }
  throw new Error("Empty PBF blob");
}

/** Iterate every OSMData block of a .osm.pbf file, synchronously, block by block (bounded memory). */
export function readPbf(file: string, v: BlockVisitor, onProgress?: (bytesRead: number, total: number) => void): void {
  const fd = openSync(file, "r");
  try {
    const total = fstatSync(fd).size;
    let pos = 0;
    const lenBuf = Buffer.alloc(4);
    let blocks = 0;
    while (pos < total) {
      readSync(fd, lenBuf, 0, 4, pos);
      const hlen = lenBuf.readUInt32BE(0);
      pos += 4;
      const hbuf = Buffer.alloc(hlen);
      readSync(fd, hbuf, 0, hlen, pos);
      pos += hlen;
      const hr = new ProtoReader(hbuf);
      let type = "", dataSize = 0;
      while (!hr.done) {
        const [f, w] = hr.key();
        if (f === 1 && w === 2) {
          const [s, e] = hr.bytes();
          type = utf8.decode(hbuf.subarray(s, e));
        } else if (f === 3 && w === 0) dataSize = hr.varint();
        else hr.skip(w);
      }
      const blob = Buffer.alloc(dataSize);
      readSync(fd, blob, 0, dataSize, pos);
      pos += dataSize;
      if (type === "OSMData") decodePrimitiveBlock(decodeBlob(blob), v);
      if (onProgress && ++blocks % 200 === 0) onProgress(pos, total);
    }
    onProgress?.(total, total);
  } finally {
    closeSync(fd);
  }
}
