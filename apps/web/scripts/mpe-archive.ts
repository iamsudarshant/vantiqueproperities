/**
 * Fill the MPE page cache from Common Crawl's public web archive (no request to Mumbai Property Exchange at all), so the
 * rate-limited live collection only spends its ~40 requests an hour on pages the archive does not hold.
 *
 *   npm run mpe:archive                         (all 2025–2026 crawls, newest capture per page wins)
 *   npm run mpe:archive -- --crawls CC-MAIN-2026-47,CC-MAIN-2026-39
 *   npm run mpe:archive -- --dry-run            (count only)
 * Then: npm run market:collect -- --source mpe --newest-first --max-pages 9000 --stop-on-first-refusal
 *       (cached pages are processed without contacting MPE).
 *
 * Each archived page keeps its capture time as fetchedAt, so prices stay dated as captured. A page already cached from
 * a later live fetch is never overwritten. Politeness towards Common Crawl: one request at a time, ≥ 1 s apart, back
 * off on 503/504 (their documented "slow down").
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import { isMpeProjectUrl } from "../src/lib/market/adapters";

const CACHE_DIR = path.resolve(process.cwd(), "..", "..", "data", "raw", "market", "mpe");
const INDEX = "https://index.commoncrawl.org";
const DATA = "https://data.commoncrawl.org";
const UA = "VantiqueDataBot/1.0 (Common Crawl reader)";

const arg = (n: string) => {
  const i = process.argv.indexOf(n);
  return i >= 0 ? (process.argv[i + 1] ?? null) : null;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let last = 0;

async function get(url: string, init: RequestInit = {}, tries = 5): Promise<Response | null> {
  for (let t = 0; t < tries; t++) {
    const wait = last + 1000 - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
    try {
      const res = await fetch(url, { ...init, headers: { "User-Agent": UA, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(180_000) });
      if (res.status === 503 || res.status === 504 || res.status === 429) {
        await res.body?.cancel().catch(() => {});
        await sleep(15_000 * (t + 1));
        continue;
      }
      return res;
    } catch {
      await sleep(10_000 * (t + 1));
    }
  }
  return null;
}

type Capture = { url: string; timestamp: string; filename: string; offset: number; length: number; crawl: string };

const cacheFile = (url: string, ext: string) => path.join(CACHE_DIR, `${createHash("sha256").update(url).digest("hex").slice(0, 32)}.${ext}`);
const tsToSql = (ts: string) => `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)} ${ts.slice(8, 10)}:${ts.slice(10, 12)}:${ts.slice(12, 14)}`;

async function listCrawl(crawl: string): Promise<Capture[] | null> {
  const q = `url=www.mumbaipropertyexchange.com/project/*&output=json&filter=status:200&filter=mime:text/html`;
  const pagesRes = await get(`${INDEX}/${crawl}-index?${q}&showNumPages=true`);
  if (!pagesRes?.ok) return null;
  const pages = Number((JSON.parse(await pagesRes.text()) as { pages?: number }).pages ?? 0);
  const out: Capture[] = [];
  for (let p = 0; p < pages; p++) {
    const res = await get(`${INDEX}/${crawl}-index?${q}&page=${p}`);
    if (!res) return null;
    if (res.status === 404) break; // "no captures"
    if (!res.ok) return null;
    for (const line of (await res.text()).split("\n")) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line) as { url: string; timestamp: string; filename: string; offset: string; length: string };
        const url = r.url.replace(/^http:/, "https:").replace(/[?#].*$/, "");
        if (isMpeProjectUrl(url)) out.push({ url, timestamp: r.timestamp, filename: r.filename, offset: Number(r.offset), length: Number(r.length), crawl });
      } catch {
        /* skip malformed line */
      }
    }
  }
  return out;
}

function dechunk(b: Buffer): Buffer {
  const parts: Buffer[] = [];
  let i = 0;
  while (i < b.length) {
    const eol = b.indexOf("\r\n", i);
    if (eol < 0) break;
    const size = parseInt(b.subarray(i, eol).toString("latin1").split(";")[0].trim(), 16);
    if (!Number.isFinite(size) || size <= 0) break;
    parts.push(b.subarray(eol + 2, eol + 2 + size));
    i = eol + 2 + size + 2;
  }
  return Buffer.concat(parts);
}

/** WARC record (one gzip member) → HTML body. */
function htmlFromWarc(gz: Buffer): string | null {
  const rec = gunzipSync(gz);
  const h1 = rec.indexOf("\r\n\r\n");
  if (h1 < 0) return null;
  const h2 = rec.indexOf("\r\n\r\n", h1 + 4);
  if (h2 < 0) return null;
  const http = rec.subarray(h1 + 4, h2).toString("latin1");
  if (!/^HTTP\/\S+\s+200/.test(http)) return null;
  let body: Buffer = rec.subarray(h2 + 4);
  if (/^transfer-encoding:\s*chunked/im.test(http)) body = dechunk(body);
  const enc = /^content-encoding:\s*(\S+)/im.exec(http)?.[1]?.toLowerCase();
  try {
    if (enc === "gzip") body = gunzipSync(body);
    else if (enc === "br") body = brotliDecompressSync(body);
    else if (enc === "deflate") body = inflateSync(body);
  } catch {
    /* Common Crawl usually stores the decoded payload despite the header */
  }
  const html = body.toString("utf8");
  return /application\/ld\+json/i.test(html) ? html : null;
}

async function main() {
  const dry = process.argv.includes("--dry-run");
  let crawls = arg("--crawls")?.split(",").map((s) => s.trim()).filter(Boolean);
  if (!crawls?.length) {
    const res = await get(`${INDEX}/collinfo.json`);
    if (!res?.ok) throw new Error("Common Crawl index is unreachable; try again later.");
    crawls = ((await res.json()) as Array<{ id: string }>).map((c) => c.id).filter((id) => /^CC-MAIN-202[56]-/.test(id));
  }
  // Newest capture per URL across crawls.
  const best = new Map<string, Capture>();
  const failedCrawls: string[] = [];
  for (const c of crawls) {
    const caps = await listCrawl(c);
    if (!caps) {
      failedCrawls.push(c);
      console.log(`${c}: index unavailable (retry later with --crawls ${c})`);
      continue;
    }
    let added = 0;
    for (const cap of caps) {
      const prev = best.get(cap.url);
      if (!prev || cap.timestamp > prev.timestamp) {
        if (!prev) added++;
        best.set(cap.url, cap);
      }
    }
    console.log(`${c}: ${caps.length} capture(s), ${added} new page(s); ${best.size} distinct so far`);
  }

  // Skip pages whose cached copy is at least as new as the capture.
  const todo = [...best.values()].filter((cap) => {
    const meta = cacheFile(cap.url, "json");
    if (!existsSync(meta)) return true;
    try {
      const m = JSON.parse(readFileSync(meta, "utf8")) as { fetchedAt?: string };
      return !m.fetchedAt || m.fetchedAt < tsToSql(cap.timestamp);
    } catch {
      return true;
    }
  });
  console.log(`\n${best.size} archived MPE project page(s); ${todo.length} newer than our cache${dry ? " (dry run)" : ""}.`);
  if (dry) return;

  mkdirSync(CACHE_DIR, { recursive: true });
  let stored = 0, failed = 0;
  for (const cap of todo) {
    const res = await get(`${DATA}/${cap.filename}`, { headers: { Range: `bytes=${cap.offset}-${cap.offset + cap.length - 1}` } });
    if (!res || (res.status !== 206 && res.status !== 200)) {
      failed++;
      continue;
    }
    try {
      const html = htmlFromWarc(Buffer.from(await res.arrayBuffer()));
      if (!html) {
        failed++;
        continue;
      }
      writeFileSync(cacheFile(cap.url, "body"), html);
      writeFileSync(cacheFile(cap.url, "json"), JSON.stringify({ url: cap.url, fetchedAt: tsToSql(cap.timestamp), status: 200, finalUrl: cap.url, via: `commoncrawl:${cap.crawl}` }));
      stored++;
      if (stored % 50 === 0) console.log(`  … ${stored} stored`);
    } catch {
      failed++;
    }
  }
  console.log(`Stored ${stored} page(s) from the archive; failed ${failed}.${failedCrawls.length ? ` Unavailable crawls: ${failedCrawls.join(", ")}.` : ""}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
