// Front-end performance probe (spec §10, plan F7). Loads a fixed URL list with Playwright (chromium) against a
// production build and records TTFB, FCP, LCP, CLS, long tasks, JS bytes, request count and whether a maplibre
// chunk was downloaded; then runs a zoom sweep on "/" (DPR 1 -> 2 -> 1 plus window resizes) and counts the
// /api/projects/map requests it causes (target: zero refetches from zoom alone).
//
// Usage (from apps/web, against a build on a separate port, never the :3000 dev server):
//   node scripts/perf/vitals.mjs [baseUrl=http://localhost:3200] [out.json] [--runs=3] [--cpu=1] [--no-coop] [--paths=/,/projects]
// Without out.json the JSON is printed to stdout. Each run uses a fresh browser context (cold cache).
// --no-coop launches Chromium with --disable-features=CrossOriginOpenerPolicy: a lab diagnostic that removes the
// headless renderer-swap stall caused by the COOP header (docs/PRODUCTION_READY_REPORT.md E.3), not a production setup.
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const args = process.argv.slice(2);
const flags = Object.fromEntries(args.filter((a) => a.startsWith("--")).map((a) => a.slice(2).split("=")));
const [baseArg, outArg] = args.filter((a) => !a.startsWith("--"));
const BASE = (baseArg || "http://localhost:3200").replace(/\/$/, "");
const RUNS = Math.max(1, Number(flags.runs ?? 3));
const CPU = Math.max(1, Number(flags.cpu ?? 1));
const NO_COOP = "no-coop" in flags;
const PATHS = flags.paths ? String(flags.paths).split(",").filter(Boolean) : ["/", "/projects", "/projects/solitaire-b-p51700000197", "/builders", "/areas"];
const VIEWPORT = { width: 1280, height: 800 };
const MAP_API = /\/api\/projects\/map(\?|$)/;

if (/:3000\b/.test(BASE)) {
  console.error("Refusing to measure :3000 (the owner's dev server). Use a production build on another port.");
  process.exit(2);
}

/** Runs in the page before any script: collects paint, LCP, CLS and long tasks. */
function observe() {
  const v = { fcp: null, lcp: null, lcpEl: null, cls: 0, longTasks: 0, longTaskMs: 0, tbt: 0 };
  window.__vitals = v;
  const on = (type, cb) => {
    try {
      new PerformanceObserver((l) => l.getEntries().forEach(cb)).observe({ type, buffered: true });
    } catch {}
  };
  on("paint", (e) => {
    if (e.name === "first-contentful-paint") v.fcp = e.startTime;
  });
  on("largest-contentful-paint", (e) => {
    v.lcp = e.startTime;
    v.lcpEl = e.element ? e.element.tagName.toLowerCase() + (e.element.id ? "#" + e.element.id : "") : null;
  });
  on("layout-shift", (e) => {
    if (!e.hadRecentInput) v.cls += e.value;
  });
  on("longtask", (e) => {
    v.longTasks += 1;
    v.longTaskMs += e.duration;
    v.tbt += Math.max(0, e.duration - 50);
  });
}

const round = (n, d = 0) => (n == null ? null : Math.round(n * 10 ** d) / 10 ** d);
const median = (xs) => {
  const s = xs.filter((x) => x != null).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Network accounting through CDP: encoded (on-the-wire) bytes per resource type. */
async function trackNetwork(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  const reqs = new Map();
  const stats = { requests: 0, jsBytes: 0, jsFiles: 0, totalBytes: 0, mapApi: 0, maplibre: false, scripts: [] };
  cdp.on("Network.requestWillBeSent", (e) => {
    stats.requests += 1;
    if (MAP_API.test(e.request.url)) stats.mapApi += 1;
  });
  cdp.on("Network.responseReceived", (e) => reqs.set(e.requestId, { type: e.type, url: e.response.url }));
  cdp.on("Network.loadingFinished", async (e) => {
    const r = reqs.get(e.requestId);
    stats.totalBytes += e.encodedDataLength;
    if (r?.type !== "Script") return;
    stats.jsBytes += e.encodedDataLength;
    stats.jsFiles += 1;
    const s = { url: r.url.replace(BASE, ""), bytes: e.encodedDataLength, maplibre: false };
    stats.scripts.push(s);
    try {
      const { body, base64Encoded } = await cdp.send("Network.getResponseBody", { requestId: e.requestId });
      const text = base64Encoded ? Buffer.from(body, "base64").toString("utf8") : body;
      if (/maplibre/i.test(text) && text.length > 200_000) {
        s.maplibre = true;
        stats.maplibre = true;
      }
    } catch {}
  });
  if (CPU > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
  return { cdp, stats };
}

async function measure(browser, p) {
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.addInitScript(observe);
  const { stats } = await trackNetwork(page);
  const t0 = Date.now();
  const resp = await page.goto(BASE + p, { waitUntil: "load", timeout: 120_000 });
  const loadMs = Date.now() - t0;
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const v = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0];
    return {
      ...window.__vitals,
      ttfb: nav ? nav.responseStart - nav.startTime : null,
      domContentLoaded: nav ? nav.domContentLoadedEventEnd : null,
      loadEvent: nav ? nav.loadEventEnd : null,
    };
  });
  await context.close();
  return {
    status: resp?.status() ?? null,
    wallLoadMs: loadMs,
    ttfb: round(v.ttfb, 1),
    fcp: round(v.fcp, 1),
    lcp: round(v.lcp, 1),
    lcpElement: v.lcpEl,
    cls: round(v.cls, 4),
    longTasks: v.longTasks,
    longTaskMs: round(v.longTaskMs, 1),
    tbt: round(v.tbt, 1),
    domContentLoaded: round(v.domContentLoaded, 1),
    loadEvent: round(v.loadEvent, 1),
    requests: stats.requests,
    jsFiles: stats.jsFiles,
    jsBytes: stats.jsBytes,
    totalBytes: stats.totalBytes,
    mapApiRequests: stats.mapApi,
    maplibreChunk: stats.maplibre,
    largestScripts: stats.scripts.sort((a, b) => b.bytes - a.bytes).slice(0, 5),
  };
}

/**
 * Zoom sweep on "/": browser zoom changes both the DPR and the CSS viewport (200% zoom of 1280x800 is a 640x400
 * CSS viewport at DPR 2), so each step sets both through CDP, then plain window resizes follow. Every
 * /api/projects/map request after the initial load counts; with no pan or filter change the target is 0.
 */
async function zoomSweep(browser) {
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.addInitScript(observe);
  const { cdp, stats } = await trackNetwork(page);
  await page.goto(BASE + "/", { waitUntil: "load", timeout: 120_000 });
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(3000);
  const initialMapApi = stats.mapApi;
  const snap = () => page.evaluate(() => ({ lt: window.__vitals.longTaskMs, n: window.__vitals.longTasks, cls: window.__vitals.cls }));
  const before = await snap();
  const steps = [
    { label: "zoom 125% (dpr1.25 1024x640)", width: 1024, height: 640, dpr: 1.25 },
    { label: "zoom 150% (dpr1.5 853x533)", width: 853, height: 533, dpr: 1.5 },
    { label: "zoom 200% (dpr2 640x400)", width: 640, height: 400, dpr: 2 },
    { label: "zoom 150% (dpr1.5 853x533)", width: 853, height: 533, dpr: 1.5 },
    { label: "zoom 100% (dpr1 1280x800)", width: 1280, height: 800, dpr: 1 },
    { label: "resize 1100x800", width: 1100, height: 800, dpr: 1 },
    { label: "resize 1440x900", width: 1440, height: 900, dpr: 1 },
    { label: "resize 1280x800", width: 1280, height: 800, dpr: 1 },
  ];
  const perStep = [];
  for (const s of steps) {
    const n0 = stats.mapApi;
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: s.width, height: s.height, deviceScaleFactor: s.dpr, mobile: false });
    await page.setViewportSize({ width: s.width, height: s.height });
    await page.waitForTimeout(1500);
    perStep.push({ step: s.label, mapApiRequests: stats.mapApi - n0 });
  }
  await page.waitForTimeout(1500);
  const after = await snap();
  await context.close();
  return {
    initialMapApiRequests: initialMapApi,
    sweepMapApiRequests: stats.mapApi - initialMapApi,
    sweepLongTasks: after.n - before.n,
    sweepLongTaskMs: round(after.lt - before.lt, 1),
    sweepCls: round(after.cls - before.cls, 4),
    perStep,
  };
}

const LAUNCH_ARGS = ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", ...(NO_COOP ? ["--disable-features=CrossOriginOpenerPolicy"] : [])];
const browser = await chromium.launch({ args: LAUNCH_ARGS });
const pages = {};
try {
  for (const p of PATHS) {
    const runs = [];
    for (let i = 0; i < RUNS; i++) runs.push(await measure(browser, p));
    const med = (k) => round(median(runs.map((r) => r[k])), k === "cls" ? 4 : 1);
    pages[p] = {
      median: Object.fromEntries(
        ["ttfb", "fcp", "lcp", "cls", "longTasks", "longTaskMs", "tbt", "requests", "jsFiles", "jsBytes", "totalBytes", "mapApiRequests"].map((k) => [k, med(k)]),
      ),
      maplibreChunk: runs.some((r) => r.maplibreChunk),
      runs,
    };
    const m = pages[p].median;
    console.error(`${p}: TTFB ${m.ttfb} LCP ${m.lcp} ms, CLS ${m.cls}, long ${m.longTaskMs} ms, JS ${m.jsBytes} B, req ${m.requests}, maplibre=${pages[p].maplibreChunk}`);
  }
  const zoom = [];
  for (let i = 0; i < RUNS; i++) zoom.push(await zoomSweep(browser));
  console.error(`zoom sweep /api/projects/map requests per run: ${zoom.map((z) => z.sweepMapApiRequests).join(", ")}`);
  const result = {
    measuredAt: new Date().toISOString(),
    base: BASE,
    runs: RUNS,
    cpuThrottle: CPU,
    viewport: VIEWPORT,
    chromiumArgs: LAUNCH_ARGS,
    note: "Lab numbers: headless chromium, no network throttling, fresh context per run (cold cache). Times in ms, sizes in encoded bytes.",
    pages,
    zoomSweep: { medianSweepMapApiRequests: median(zoom.map((z) => z.sweepMapApiRequests)), runs: zoom },
  };
  const json = JSON.stringify(result, null, 2);
  if (outArg) {
    mkdirSync(path.dirname(path.resolve(outArg)), { recursive: true });
    writeFileSync(outArg, json + "\n");
    console.error(`Wrote ${path.resolve(outArg)}`);
  } else {
    process.stdout.write(json + "\n");
  }
} finally {
  await browser.close();
}
