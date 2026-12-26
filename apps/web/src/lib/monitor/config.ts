/**
 * Monitoring thresholds and probe targets. Edit here; every check reads its limits from this object.
 * `warn`/`fail` are exclusive limits ("warn when more than N"); null disables that level.
 */
import type { HttpThreshold, Threshold, TrendThreshold, Status } from "./evaluate";

/** Generic User-Agent for external probes (no contact details, no product secrets). */
export const MONITOR_UA = "Mozilla/5.0 (compatible; uptime-monitor/1.0)";

export const MONITOR_CONFIG = {
  db: {
    latency: { direction: "above", warn: 500, fail: 5000 } satisfies Threshold,
    pendingMigrations: { direction: "above", warn: 0, fail: null } satisfies Threshold,
  },
  app: {
    defaultBaseUrl: "http://localhost:3000",
    timeoutMs: 30_000,
    // Dev mode compiles routes on first hit; production should be far below these.
    http: { latencyWarnMs: 4000, latencyFailMs: 20_000 } satisfies HttpThreshold,
  },
  external: {
    timeoutMs: 15_000,
    http: { latencyWarnMs: 5000, latencyFailMs: 14_000 } satisfies HttpThreshold,
    targets: [
      { id: "ext.openfreemap", label: "OpenFreeMap style JSON", url: "https://tiles.openfreemap.org/styles/liberty", expect: "json" as const },
      // z10 tiles over Mumbai (x=719, y=456).
      { id: "ext.aws_terrain", label: "AWS terrain tile", url: "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/10/719/456.png", expect: "binary" as const },
      { id: "ext.eox_satellite", label: "EOX satellite tile", url: "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/10/456/719.jpg", expect: "binary" as const },
    ],
  },
  overpass: {
    timeoutMs: 25_000,
    // The mirrors the geo jobs actually use. overpass-api.de answers 406 to this client (policy: not contacted).
    mirrors: [
      { id: "overpass.mail_ru", label: "Overpass maps.mail.ru", url: "https://maps.mail.ru/osm/tools/overpass/api/interpreter" },
      { id: "overpass.kumi", label: "Overpass overpass.kumi.systems", url: "https://overpass.kumi.systems/api/interpreter" },
    ],
    /** Tiny query (one node bbox in Mumbai): proves the interpreter answers, not just the front page. */
    probeQuery: "[out:json][timeout:15];node(19.0700,72.8700,19.0710,72.8710);out ids 1;",
    mirrorDownStatus: "warn" as Status,
    noneUpStatus: "fail" as Status,
  },
  freshness: {
    registryImportAgeDays: { direction: "above", warn: 45, fail: 90 } satisfies Threshold,
    pipelineBatchAgeDays: { direction: "above", warn: 14, fail: null } satisfies Threshold,
    stuckBatchHours: 6,
    candidatesPending: { direction: "above", warn: 500, fail: null } satisfies Threshold,
    pins: { warnDropPct: 0, failDropPct: 5, warnIfZero: true } satisfies TrendThreshold,
    qualityAgeDays: { direction: "above", warn: 7, fail: 30 } satisfies Threshold,
    qualityCoveragePct: { direction: "below", warn: 95, fail: 50 } satisfies Threshold,
    openConflicts: { direction: "above", warn: 50, fail: 1000 } satisfies Threshold,
    failedJobs24h: { direction: "above", warn: 0, fail: 50 } satisfies Threshold,
  },
  backups: {
    ageHours: { direction: "above", warn: 26, fail: 72 } satisfies Threshold,
    minBytes: { direction: "below", warn: 1_000_000, fail: 100_000 } satisfies Threshold,
  },
  disk: {
    freeGb: { direction: "below", warn: 5, fail: 1 } satisfies Threshold,
    freePct: { direction: "below", warn: 10, fail: 5 } satisfies Threshold,
  },
  logs: {
    auditFailures24h: { direction: "above", warn: 0, fail: 20 } satisfies Threshold,
    failedImports7d: { direction: "above", warn: 0, fail: null } satisfies Threshold,
    appErrorLines: { direction: "above", warn: 0, fail: 50 } satisfies Threshold,
    tailBytes: 256 * 1024,
  },
  runs: {
    /** JSON reports kept in data/monitor (15-min schedule ≈ 2 days). */
    keepReports: 200,
    /** The admin "Run checks now" button: at most one run per this many seconds (any user). */
    adminMinIntervalS: 120,
  },
} as const;

export type MonitorConfig = typeof MONITOR_CONFIG;
