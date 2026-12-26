/**
 * Pure helpers for OSM line layers (highways): merge ways that continue each other and simplify them.
 * Coordinates are [lng, lat].
 */

export type Coord = [number, number];

export type OsmWay = {
  id: number;
  nodes: number[];
  coords: Coord[];
  tags: { highway: string; name: string | null; ref: string | null };
};

export type MergedLine = {
  key: string;
  highway: string;
  name: string | null;
  ref: string | null;
  wayIds: number[];
  coords: Coord[];
};

function perpDist(p: Coord, a: Coord, b: Coord): number {
  // Planar distance in degrees, with longitude scaled by cos(lat) so tolerance is ~isotropic.
  const k = Math.cos((((a[1] + b[1]) / 2) * Math.PI) / 180);
  const ax = a[0] * k, bx = b[0] * k, px = p[0] * k;
  const dx = bx - ax, dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - ax, p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), p[1] - (a[1] + t * dy));
}

/** Douglas–Peucker simplification (iterative). Keeps the first and last point. Tolerance in degrees of latitude. */
export function simplify(coords: Coord[], tolerance: number): Coord[] {
  if (coords.length <= 2) return coords.slice();
  const keep = new Uint8Array(coords.length);
  keep[0] = 1;
  keep[coords.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, coords.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    let maxD = -1, idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = perpDist(coords[i], coords[s], coords[e]);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (idx !== -1 && maxD > tolerance) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  return coords.filter((_, i) => keep[i]);
}

export const lineKey = (t: OsmWay["tags"]) => `${t.highway}|${t.name ?? ""}|${t.ref ?? ""}`;

/**
 * Merge ways with identical (highway class, name, ref) that share an end node, so a road becomes a few long
 * LineStrings instead of hundreds of segments. Only unambiguous joins are made: an end node shared by exactly
 * two ways of the group. Junctions where 3+ ways meet (e.g. both carriageways + a branch) stay split.
 */
export function mergeWays(ways: OsmWay[]): MergedLine[] {
  const groups = new Map<string, OsmWay[]>();
  for (const w of ways) {
    if (w.coords.length < 2 || w.nodes.length !== w.coords.length) continue;
    const k = lineKey(w.tags);
    const g = groups.get(k);
    if (g) g.push(w);
    else groups.set(k, [w]);
  }
  const out: MergedLine[] = [];
  for (const [key, group] of groups) {
    const ends = new Map<number, OsmWay[]>();
    for (const w of group) {
      for (const n of [w.nodes[0], w.nodes[w.nodes.length - 1]]) {
        const l = ends.get(n);
        if (l) {
          if (!l.includes(w)) l.push(w);
        } else ends.set(n, [w]);
      }
    }
    const used = new Set<number>();
    const partner = (node: number, self: OsmWay): OsmWay | null => {
      const l = ends.get(node);
      if (!l || l.length !== 2) return null;
      const o = l[0] === self ? l[1] : l[0];
      return used.has(o.id) || o === self ? null : o;
    };
    // Start chains at ways that have a free end first, then handle remaining closed loops.
    const order = [...group].sort((a, b) => {
      const free = (w: OsmWay) => Number((ends.get(w.nodes[0])?.length ?? 0) !== 2) + Number((ends.get(w.nodes[w.nodes.length - 1])?.length ?? 0) !== 2);
      return free(b) - free(a) || a.id - b.id;
    });
    for (const start of order) {
      if (used.has(start.id)) continue;
      used.add(start.id);
      let nodes = start.nodes.slice();
      let coords = start.coords.slice();
      const ids = [start.id];
      // Extend forward from the tail, then backward from the head.
      for (const dir of ["tail", "head"] as const) {
        let cur: OsmWay = start;
        for (;;) {
          const endNode = dir === "tail" ? nodes[nodes.length - 1] : nodes[0];
          const next = partner(endNode, cur);
          if (!next) break;
          used.add(next.id);
          let nn = next.nodes, nc = next.coords;
          if (dir === "tail") {
            if (nn[0] !== endNode) {
              nn = [...nn].reverse();
              nc = [...nc].reverse();
            }
            nodes = nodes.concat(nn.slice(1));
            coords = coords.concat(nc.slice(1));
            ids.push(next.id);
          } else {
            if (nn[nn.length - 1] !== endNode) {
              nn = [...nn].reverse();
              nc = [...nc].reverse();
            }
            nodes = nn.slice(0, -1).concat(nodes);
            coords = nc.slice(0, -1).concat(coords);
            ids.unshift(next.id);
          }
          cur = next;
        }
      }
      out.push({ key, highway: start.tags.highway, name: start.tags.name, ref: start.tags.ref, wayIds: ids, coords });
    }
  }
  return out;
}

/** WKT LINESTRING with coordinates rounded to 6 decimals (~0.1 m); null if fewer than 2 distinct points. */
export function lineWkt(coords: Coord[]): string | null {
  const pts: string[] = [];
  for (const [x, y] of coords) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const s = `${Math.round(x * 1e6) / 1e6} ${Math.round(y * 1e6) / 1e6}`;
    if (pts[pts.length - 1] !== s) pts.push(s);
  }
  return pts.length >= 2 ? `LINESTRING(${pts.join(",")})` : null;
}
