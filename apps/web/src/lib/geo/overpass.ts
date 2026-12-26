/**
 * Polite, resilient client for the public Overpass API mirrors (OpenStreetMap, ODbL).
 *
 * - Rotates between mirrors; an endpoint that answers 403/406 (blocked for this client) is disabled
 *   for the rest of the run, one that keeps failing is cooled down.
 * - Treats a 200 response carrying an Overpass "runtime error" remark (timeout / out of memory) as a
 *   failure: such responses are partial and must never be cached as complete.
 * - Exponential backoff with jitter between attempts; longer waits after 429/504.
 * - Tiles: a failing tile is split into 4 sub-tiles (recursively, up to `maxSplitDepth`) before it is
 *   given up and reported; a failed tile never aborts the run.
 * - Per-tile JSON disk cache so re-runs resume where they stopped.
 *
 * No CAPTCHA/login/rate-limit bypass: blocked endpoints are respected, not worked around.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const OVERPASS_ENDPOINTS = [
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  // Main instance last: it currently answers 406 to this client and is then skipped for the run.
  "https://overpass-api.de/api/interpreter",
];
export const OVERPASS_UA = "MMR-Property-Map/0.1 (open-data research; respects usage policy)";

export type OverpassElement = {
  type: "node" | "way" | "relation";
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  nodes?: number[];
  geometry?: Array<{ lat: number; lon: number } | null>;
  members?: Array<{ type: string; ref: number; role: string; geometry?: Array<{ lat: number; lon: number } | null> }>;
  tags?: Record<string, string>;
};
export type OverpassResponse = { elements: OverpassElement[]; remark?: string; osm3s?: { timestamp_osm_base?: string } };

export type BBox = { s: number; w: number; n: number; e: number };

const round = (x: number) => Math.round(x * 10000) / 10000;

/** Split an envelope into a grid of tiles of `step` degrees (edges clipped to the envelope). */
export function tileGrid(env: BBox, step: number): BBox[] {
  const out: BBox[] = [];
  for (let s = env.s; s < env.n - 1e-9; s = round(s + step)) {
    for (let w = env.w; w < env.e - 1e-9; w = round(w + step)) {
      out.push({ s: round(s), w: round(w), n: round(Math.min(s + step, env.n)), e: round(Math.min(w + step, env.e)) });
    }
  }
  return out;
}

/** Split a tile into 4 quadrants. */
export function splitTile(t: BBox): BBox[] {
  const mLat = round((t.s + t.n) / 2);
  const mLng = round((t.w + t.e) / 2);
  return [
    { s: t.s, w: t.w, n: mLat, e: mLng },
    { s: t.s, w: mLng, n: mLat, e: t.e },
    { s: mLat, w: t.w, n: t.n, e: mLng },
    { s: mLat, w: mLng, n: t.n, e: t.e },
  ];
}

export const bboxParam = (t: BBox) => `${t.s},${t.w},${t.n},${t.e}`;
export const tileKey = (t: BBox) => `${t.s.toFixed(4)}_${t.w.toFixed(4)}_${t.n.toFixed(4)}_${t.e.toFixed(4)}`;

/** True when Overpass returned 200 but aborted the query (the element list is then incomplete). */
export function isIncomplete(json: OverpassResponse): boolean {
  return typeof json.remark === "string" && /runtime error|timed out|out of memory|Query run out/i.test(json.remark);
}

type FetchLike = (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export type OverpassClientOptions = {
  endpoints?: string[];
  attemptsPerQuery?: number;
  requestTimeoutMs?: number;
  baseDelayMs?: number;
  /** Pause after every successful request (politeness). */
  politeDelayMs?: number;
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  /** Checked before every attempt: stop retrying once it returns true (e.g. a time budget). */
  shouldStop?: () => boolean;
  log?: (msg: string) => void;
};

export class OverpassClient {
  private readonly endpoints: string[];
  private readonly disabled = new Set<string>();
  private readonly cooldownUntil = new Map<string, number>();
  private readonly failures = new Map<string, number>();
  private readonly timeouts = new Map<string, number>();
  private next = 0;
  readonly stats = { requests: 0, ok: 0, failed: 0, byStatus: {} as Record<string, number> };

  constructor(private readonly opt: OverpassClientOptions = {}) {
    this.endpoints = opt.endpoints ?? OVERPASS_ENDPOINTS;
  }

  private sleep(ms: number) {
    return (this.opt.sleep ?? ((t: number) => new Promise<void>((r) => setTimeout(r, t))))(ms);
  }

  private log(msg: string) {
    (this.opt.log ?? (() => {}))(msg);
  }

  private pickEndpoint(): string | null {
    const live = this.endpoints.filter((e) => !this.disabled.has(e));
    if (!live.length) return null;
    const now = Date.now();
    for (let i = 0; i < live.length; i++) {
      const ep = live[(this.next + i) % live.length];
      if ((this.cooldownUntil.get(ep) ?? 0) <= now) {
        this.next = (this.next + i + 1) % live.length;
        return ep;
      }
    }
    // Everything cooling down: use the one that comes back first.
    return live.reduce((a, b) => ((this.cooldownUntil.get(a) ?? 0) <= (this.cooldownUntil.get(b) ?? 0) ? a : b));
  }

  /** All endpoints refused this client (403/406): nothing more to try this run. */
  get allBlocked(): boolean {
    return this.endpoints.every((e) => this.disabled.has(e));
  }

  /** Run one query with retries across mirrors. Throws with the last error if every attempt fails. */
  async query(q: string): Promise<OverpassResponse> {
    const attempts = this.opt.attemptsPerQuery ?? 4;
    const timeoutMs = this.opt.requestTimeoutMs ?? 150_000;
    const base = this.opt.baseDelayMs ?? 4000;
    const doFetch: FetchLike = this.opt.fetchImpl ?? ((u, i) => fetch(u, i));
    let lastErr = "no endpoint available";
    let prevErr: string | undefined;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0 && this.opt.shouldStop?.()) {
        lastErr += " (stopped: time budget)";
        break;
      }
      const ep = this.pickEndpoint();
      if (!ep) break;
      const wait = (this.cooldownUntil.get(ep) ?? 0) - Date.now();
      if (wait > 0) await this.sleep(Math.min(wait, 60_000));
      let status = "network";
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      this.stats.requests++;
      try {
        const res = await doFetch(ep, {
          method: "POST",
          headers: { "User-Agent": OVERPASS_UA, Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
          body: `data=${encodeURIComponent(q)}`,
          signal: ctl.signal,
        });
        status = String(res.status);
        const text = await res.text();
        if (res.ok && text.trimStart().startsWith("{")) {
          const json = JSON.parse(text) as OverpassResponse;
          if (isIncomplete(json)) {
            status = "remark";
            lastErr = `${host(ep)}: incomplete (${json.remark!.slice(0, 100)})`;
          } else {
            this.stats.ok++;
            this.stats.byStatus["200"] = (this.stats.byStatus["200"] ?? 0) + 1;
            this.failures.set(ep, 0);
            this.timeouts.set(ep, 0);
            if (this.opt.politeDelayMs ?? 1500) await this.sleep(this.opt.politeDelayMs ?? 1500);
            return json;
          }
        } else {
          lastErr = `${host(ep)}: HTTP ${res.status} ${text.replace(/\s+/g, " ").slice(0, 80)}`;
        }
      } catch (e) {
        status = ctl.signal.aborted ? "timeout" : "network";
        lastErr = `${host(ep)}: ${ctl.signal.aborted ? `client timeout after ${Math.round(timeoutMs / 1000)}s` : e instanceof Error ? e.message : String(e)}`;
      } finally {
        clearTimeout(timer);
      }
      this.stats.byStatus[status] = (this.stats.byStatus[status] ?? 0) + 1;
      if (status === "403" || status === "406") {
        // The operator refuses this client: respect it for the rest of the run. Keep the previous (more useful) error.
        this.disabled.add(ep);
        this.log(`  ${host(ep)} refuses this client (HTTP ${status}); skipping it for this run`);
        if (attempt > 0 || this.endpoints.length > 1) lastErr = prevErr ?? lastErr;
        continue;
      }
      prevErr = lastErr;
      const n = (this.failures.get(ep) ?? 0) + 1;
      this.failures.set(ep, n);
      if (status === "timeout") {
        const t = (this.timeouts.get(ep) ?? 0) + 1;
        this.timeouts.set(ep, t);
        // A mirror that hangs twice in a row is effectively down: stop spending minutes on it this run.
        if (t >= 2 && this.endpoints.some((e) => e !== ep && !this.disabled.has(e))) {
          this.disabled.add(ep);
          this.log(`  ${host(ep)} hung twice in a row; skipping it for this run`);
        }
      } else this.timeouts.set(ep, 0);
      // Busy/overloaded mirrors get a longer cool-down.
      // A mirror that hangs until our client timeout gets the longest cool-down: it costs the most time.
      const busy = status === "429" || status === "504" || status === "503";
      const step = status === "timeout" ? 120_000 : busy ? 15_000 : 10_000;
      this.cooldownUntil.set(ep, Date.now() + Math.min(600_000, step * n));
      const backoff = Math.min(60_000, base * 2 ** attempt) * (0.75 + Math.random() * 0.5);
      this.log(`  attempt ${attempt + 1}/${attempts} failed: ${lastErr}; waiting ${Math.round(backoff / 1000)}s`);
      await this.sleep(backoff);
    }
    this.stats.failed++;
    throw new Error(lastErr);
  }
}

function host(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export type TileResult = { tile: BBox; ok: boolean; fromCache: boolean; elements: OverpassElement[]; failedLeaves: BBox[]; error?: string };

export type TileFetchOptions = {
  client: OverpassClient;
  cacheDir: string;
  cachePrefix: string;
  /** Build the query for a bbox string "s,w,n,e". */
  buildQuery: (bbox: string) => string;
  refetch?: boolean;
  maxSplitDepth?: number;
  /** Stop splitting / fetching once this returns true (time budget). */
  shouldStop?: () => boolean;
  /**
   * Split an uncached tile straight away instead of querying it whole (known-dense areas where the whole
   * tile always times out). Sub-tiles count towards maxSplitDepth.
   */
  preSplit?: (t: BBox, depth: number) => boolean;
  log?: (msg: string) => void;
};

/**
 * Fetch one tile (cache first). On failure, split into 4 sub-tiles and recurse up to maxSplitDepth.
 * When all sub-tiles succeed, the merged result is cached under the parent tile key so re-runs are fast.
 * Never throws for network problems: failures are returned in `failedLeaves`.
 */
export async function fetchTile(t: BBox, o: TileFetchOptions, depth = 0): Promise<TileResult> {
  mkdirSync(o.cacheDir, { recursive: true });
  const file = path.join(o.cacheDir, `${o.cachePrefix}_${tileKey(t)}.json`);
  if (!o.refetch && existsSync(file)) {
    try {
      const json = JSON.parse(readFileSync(file, "utf8")) as OverpassResponse;
      if (!isIncomplete(json)) return { tile: t, ok: true, fromCache: true, elements: json.elements ?? [], failedLeaves: [] };
    } catch {
      // Corrupt cache file: fetch again.
    }
  }
  if (o.shouldStop?.()) return { tile: t, ok: false, fromCache: false, elements: [], failedLeaves: [t], error: "time budget exhausted" };
  let error = "pre-split (dense area)";
  const maxDepth = o.maxSplitDepth ?? 1;
  const preSplit = depth < maxDepth && !!o.preSplit?.(t, depth);
  if (!preSplit) {
    try {
      const json = await o.client.query(o.buildQuery(bboxParam(t)));
      writeFileSync(file, JSON.stringify(json));
      return { tile: t, ok: true, fromCache: false, elements: json.elements ?? [], failedLeaves: [] };
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  if (depth >= maxDepth || o.client.allBlocked || o.shouldStop?.()) {
    o.log?.(`  ✗ tile ${bboxParam(t)} failed: ${error}`);
    return { tile: t, ok: false, fromCache: false, elements: [], failedLeaves: [t], error };
  }
  o.log?.(preSplit ? `  tile ${bboxParam(t)}: dense area, fetching as 4 sub-tiles` : `  tile ${bboxParam(t)} failed (${error}); splitting into 4`);
  const parts: TileResult[] = [];
  for (const sub of splitTile(t)) parts.push(await fetchTile(sub, o, depth + 1));
  const elements = dedupeElements(parts.flatMap((p) => p.elements));
  const failedLeaves = parts.flatMap((p) => p.failedLeaves);
  const ok = failedLeaves.length === 0;
  if (ok) writeFileSync(file, JSON.stringify({ elements, remark: undefined, splitInto: 4 }));
  return { tile: t, ok, fromCache: false, elements, failedLeaves, error: ok ? undefined : error };
}

export function dedupeElements(els: OverpassElement[]): OverpassElement[] {
  return [...new Map(els.map((e) => [`${e.type}/${e.id}`, e])).values()];
}
