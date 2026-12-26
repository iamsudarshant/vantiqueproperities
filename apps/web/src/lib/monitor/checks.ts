/**
 * Monitoring checks (DB, app pages, external map services, Overpass mirrors, data freshness, backups, disk, logs).
 * Used by scripts/monitor-health.ts and the /admin/health "Run checks now" action. Database access goes through
 * an injected QueryFn so the same code runs in the CLI and in the Next server.
 *
 * External probes send at most one request per target per run, with a generic User-Agent.
 * Nothing secret is ever put into a check: the DB URL is masked and error messages are sanitised.
 */
import { existsSync, readdirSync, readFileSync, statSync, statfsSync, openSync, readSync, closeSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MONITOR_CONFIG as C, MONITOR_UA } from "./config";
import {
  ageHours, countStatuses, evalCountTrend, evalHttp, evalThreshold, maskDbUrl, sanitizeError, worst,
  type Status,
} from "./evaluate";

export type QueryFn = <T>(sql: string, params?: unknown[]) => Promise<T[]>;

export type CheckGroup = "Database" | "App" | "External maps" | "Overpass" | "Data freshness" | "Backups" | "Disk" | "Logs";

export type Check = {
  id: string;
  group: CheckGroup;
  label: string;
  status: Status;
  /** Short human value, e.g. "200 in 312 ms" or "19 pins". */
  value: string;
  detail?: string;
};

export type MonitorMetrics = {
  pinsCount: number | null;
  qualityMean: number | null;
  qualityScored: number | null;
  qualityDistribution: Record<string, number> | null;
  overpassUp: string[];
  candidatesPending: number | null;
  openConflicts: number | null;
  failedJobs24h: number | null;
  migrationsApplied: number | null;
};

export type MonitorReport = {
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  trigger: string;
  baseUrl: string;
  database: string;
  overall: Status;
  counts: Record<Status, number>;
  checks: Check[];
  metrics: MonitorMetrics;
};

export type RetryGeoState = {
  lastRunAt?: string;
  lastResult?: string;
  mirror?: string | null;
  jobs?: Record<string, { lastExit: number | null; lastRunAt: string; completedAt?: string | null; summary?: string }>;
};

/** Repository root (folder holding db/migrations), found by walking up from the working directory. */
export function repoRoot(start = process.cwd()): string {
  let dir = path.resolve(start);
  for (let i = 0; i < 6; i++) {
    if (existsSync(path.join(dir, "db", "migrations"))) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return path.resolve(start, "..", "..");
}

export const monitorDir = (root = repoRoot()) => path.join(root, "data", "monitor");

const fmtN = (n: number) => n.toLocaleString("en-IN");
const fmtAge = (h: number | null) =>
  h == null ? "unknown" : h < 1 ? `${Math.round(h * 60)} min` : h < 48 ? `${h.toFixed(1)} h` : `${(h / 24).toFixed(1)} days`;
const errMsg = (e: unknown) => sanitizeError(e instanceof Error ? e.message : String(e), process.env.DATABASE_URL);

/* ---------- HTTP probe ---------- */
type Probe = { status: number | null; ms: number | null; body?: string; error?: string; contentType?: string };

async function probe(url: string, init: RequestInit & { timeoutMs: number; readBody?: boolean }): Promise<Probe> {
  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      ...init,
      redirect: "manual",
      signal: AbortSignal.timeout(init.timeoutMs),
      headers: { "User-Agent": MONITOR_UA, ...(init.headers ?? {}) },
      cache: "no-store",
    });
    const body = init.readBody ? (await res.text()).slice(0, 200_000) : (await res.arrayBuffer(), undefined);
    return { status: res.status, ms: Date.now() - t0, body, contentType: res.headers.get("content-type") ?? undefined };
  } catch (e) {
    const name = e instanceof Error ? e.name : "";
    return { status: null, ms: Date.now() - t0, error: name === "TimeoutError" ? `timed out after ${init.timeoutMs} ms` : errMsg(e) };
  }
}

const probeValue = (p: Probe) => (p.status == null ? `no response (${p.error})` : `HTTP ${p.status} in ${fmtN(p.ms ?? 0)} ms`);

/* ---------- Database ---------- */
async function checkDatabase(q: QueryFn, root: string): Promise<{ checks: Check[]; ok: boolean; applied: number | null }> {
  const t0 = Date.now();
  try {
    await q("SELECT 1 AS ok");
  } catch (e) {
    return {
      ok: false, applied: null,
      checks: [{ id: "db.connect", group: "Database", label: "Database connection", status: "fail", value: "unreachable", detail: `${maskDbUrl(process.env.DATABASE_URL)}: ${errMsg(e)}` }],
    };
  }
  const ms = Date.now() - t0;
  const checks: Check[] = [{
    id: "db.connect", group: "Database", label: "Database connection",
    status: evalThreshold(ms, C.db.latency), value: `connected in ${ms} ms`, detail: maskDbUrl(process.env.DATABASE_URL),
  }];
  let applied: number | null = null;
  try {
    const rows = await q<{ filename: string }>("SELECT filename FROM schema_migrations ORDER BY filename");
    applied = rows.length;
    const done = new Set(rows.map((r) => r.filename));
    const dir = path.join(root, "db", "migrations");
    const files = existsSync(dir) ? readdirSync(dir).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort() : [];
    const pending = files.filter((f) => !done.has(f));
    const latest = rows.at(-1)?.filename ?? "none";
    checks.push({
      id: "db.migrations", group: "Database", label: "Migration level",
      status: evalThreshold(pending.length, C.db.pendingMigrations),
      value: `${latest} (${applied} applied)`,
      detail: pending.length ? `Pending: ${pending.join(", ")}. Run npm run db:migrate.` : "All migration files applied.",
    });
  } catch (e) {
    checks.push({ id: "db.migrations", group: "Database", label: "Migration level", status: "fail", value: "unknown", detail: errMsg(e) });
  }
  return { checks, ok: true, applied };
}

/* ---------- App pages ---------- */
async function checkApp(q: QueryFn | null, baseUrl: string): Promise<Check[]> {
  let slug: string | null = null;
  let area: string | null = null;
  if (q) {
    try {
      [{ slug } = { slug: null }] = await q<{ slug: string }>(
        "SELECT slug FROM projects WHERE is_published = 1 ORDER BY location_status <> 'pending' DESC, id LIMIT 1",
      );
      [{ slug: area } = { slug: null }] = await q<{ slug: string }>(
        "SELECT slug FROM geo_areas WHERE level = 'district' AND is_published = 1 ORDER BY id LIMIT 1",
      );
    } catch {}
  }
  const targets: { id: string; label: string; path: string | null; json?: boolean }[] = [
    { id: "app.home", label: "Home (map)", path: "/" },
    { id: "app.project", label: "Project page", path: slug ? `/projects/${encodeURIComponent(slug)}` : null },
    { id: "app.developers", label: "Developers", path: "/developers" },
    { id: "app.area", label: "Area page", path: area ? `/areas/${encodeURIComponent(area)}` : null },
    { id: "app.api_health", label: "API: /api/health", path: "/api/health", json: true },
    { id: "app.api_projects", label: "API: /api/projects", path: "/api/projects", json: true },
    { id: "app.api_map", label: "API: /api/projects/map", path: "/api/projects/map", json: true },
    { id: "app.api_suggest", label: "API: /api/search/suggest", path: "/api/search/suggest?q=tower", json: true },
    { id: "app.api_infra", label: "API: /api/infra", path: "/api/infra?layer=metro_station", json: true },
    { id: "app.api_boundaries", label: "API: /api/geo/boundaries", path: "/api/geo/boundaries?level=district", json: true },
  ];
  const out: Check[] = [];
  // Sequential: gentle on a dev server that compiles each route on first request.
  for (const t of targets) {
    if (!t.path) {
      out.push({ id: t.id, group: "App", label: t.label, status: "warn", value: "skipped", detail: "No published row to probe (database unavailable or empty)." });
      continue;
    }
    const p = await probe(baseUrl + t.path, { method: "GET", timeoutMs: C.app.timeoutMs, readBody: t.json });
    let status = evalHttp(p.status, p.ms, C.app.http);
    let detail = t.path;
    if (t.json && p.status === 200) {
      try {
        const j = JSON.parse(p.body ?? "");
        if (t.id === "app.api_health" && j?.status !== "ok") {
          status = "fail";
          detail += ` reports ${String(j?.status)}`;
        }
      } catch {
        status = "fail";
        detail += " returned invalid JSON";
      }
    }
    out.push({ id: t.id, group: "App", label: t.label, status, value: probeValue(p), detail });
  }
  return out;
}

/* ---------- External map services ---------- */
async function checkExternal(): Promise<Check[]> {
  return Promise.all(C.external.targets.map(async (t) => {
    const p = await probe(t.url, { method: "GET", timeoutMs: C.external.timeoutMs, readBody: t.expect === "json" });
    let status = evalHttp(p.status, p.ms, C.external.http);
    let detail = new URL(t.url).host;
    if (t.expect === "json" && p.status === 200) {
      try {
        if (!JSON.parse(p.body ?? "")?.version) throw new Error();
      } catch {
        status = "fail";
        detail += ": response is not a style JSON";
      }
    }
    return { id: t.id, group: "External maps" as const, label: t.label, status, value: probeValue(p), detail };
  }));
}

/* ---------- Overpass ---------- */
export async function checkOverpass(root: string): Promise<{ checks: Check[]; up: string[] }> {
  const results = await Promise.all(C.overpass.mirrors.map(async (m) => {
    const p = await probe(m.url, {
      method: "POST",
      timeoutMs: C.overpass.timeoutMs,
      readBody: true,
      body: new URLSearchParams({ data: C.overpass.probeQuery }).toString(),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
    let up = p.status === 200;
    let why = "";
    if (up) {
      try {
        const j = JSON.parse(p.body ?? "");
        if (!Array.isArray(j?.elements)) throw new Error("no elements array");
        if (typeof j.remark === "string" && /runtime error|timed out|out of memory/i.test(j.remark)) throw new Error("runtime error remark");
      } catch (e) {
        up = false;
        why = `: ${e instanceof Error ? e.message : "invalid response"}`;
      }
    }
    return { m, p, up, why };
  }));
  const up = results.filter((r) => r.up).map((r) => new URL(r.m.url).host);
  const checks: Check[] = results.map(({ m, p, up, why }) => ({
    id: m.id, group: "Overpass", label: m.label,
    status: up ? evalHttp(p.status, p.ms, { latencyWarnMs: 15_000, latencyFailMs: C.overpass.timeoutMs + 1 }) : C.overpass.mirrorDownStatus,
    value: up ? `up (${probeValue(p)})` : `down (${probeValue(p)}${why})`,
    detail: new URL(m.url).host,
  }));
  checks.unshift({
    id: "overpass.any", group: "Overpass", label: "Overpass available for geo jobs",
    status: up.length ? "ok" : C.overpass.noneUpStatus,
    value: up.length ? `up: ${up.join(", ")}` : "no mirror reachable",
    detail: up.length
      ? "geo:highways and geo:osm-locate can resume (scripts/monitor-retry-geo.ts runs them)."
      : "Geo jobs stay paused. overpass-api.de is not contacted (answers 406 to this client).",
  });
  // Last retry-geo run (written by scripts/monitor-retry-geo.ts).
  const st = readRetryGeoState(root);
  if (st?.lastRunAt) {
    const jobs = Object.entries(st.jobs ?? {}).map(([k, j]) => `${k}: ${j.completedAt ? "complete" : j.lastExit === 2 ? "incomplete" : j.lastExit === 0 ? "ok" : `exit ${j.lastExit}`}`);
    const bad = Object.values(st.jobs ?? {}).some((j) => !j.completedAt && j.lastExit != null && j.lastExit !== 0 && j.lastExit !== 2);
    checks.push({
      id: "overpass.retry_geo", group: "Overpass", label: "Geo job retry (last run)",
      status: bad ? "warn" : "ok", value: `${st.lastResult ?? "?"}, ${fmtAge(ageHours(st.lastRunAt))} ago`, detail: jobs.join("; ") || undefined,
    });
  } else {
    checks.push({ id: "overpass.retry_geo", group: "Overpass", label: "Geo job retry (last run)", status: "ok", value: "never run", detail: "Schedule scripts/monitor-retry-geo.ts (docs/MONITORING.md)." });
  }
  return { checks, up };
}

export function readRetryGeoState(root = repoRoot()): RetryGeoState | null {
  const f = path.join(monitorDir(root), "retry-geo-state.json");
  try {
    return JSON.parse(readFileSync(f, "utf8")) as RetryGeoState;
  } catch {
    return null;
  }
}

/* ---------- Data freshness ---------- */
async function checkFreshness(q: QueryFn, prevPins: number | null): Promise<{ checks: Check[]; metrics: Partial<MonitorMetrics> }> {
  const F = C.freshness;
  const checks: Check[] = [];
  const metrics: Partial<MonitorMetrics> = {};
  const safe = async (id: string, label: string, fn: () => Promise<Check | Check[]>) => {
    try {
      const r = await fn();
      checks.push(...(Array.isArray(r) ? r : [r]));
    } catch (e) {
      checks.push({ id, group: "Data freshness", label, status: "fail", value: "query failed", detail: errMsg(e) });
    }
  };
  const hoursSql = (col: string) => `TIMESTAMPDIFF(MINUTE, ${col}, UTC_TIMESTAMP()) / 60`;

  await safe("data.registry_import", "Last registry import", async () => {
    const [r] = await q<{ at: string | null; h: number | null; n: number }>(
      `SELECT MAX(updated_at) AS at, ${hoursSql("MAX(updated_at)")} AS h, COUNT(*) AS n FROM imports WHERE status = 'published'`,
    );
    const days = r?.h == null ? null : Number(r.h) / 24;
    return {
      id: "data.registry_import", group: "Data freshness", label: "Last registry import",
      status: evalThreshold(days, F.registryImportAgeDays, "fail"),
      value: r?.at ? `${r.at} UTC (${fmtAge(r.h == null ? null : Number(r.h))} ago)` : "never",
      detail: `${r?.n ?? 0} published imports. Monthly refresh: Admin → Imports.`,
    };
  });

  await safe("data.pipeline", "Last enrichment/pipeline batch", async () => {
    const [b] = await q<{ at: string | null; h: number | null; stuck: number; batches: number }>(
      `SELECT MAX(COALESCE(finished_at, started_at)) AS at, ${hoursSql("MAX(COALESCE(finished_at, started_at))")} AS h,
              SUM(status = 'running' AND started_at < UTC_TIMESTAMP() - INTERVAL ? HOUR) AS stuck, COUNT(*) AS batches
       FROM pipeline_batches`, [F.stuckBatchHours],
    );
    const [e] = await q<{ at: string | null; h: number | null }>(
      `SELECT MAX(updated_at) AS at, ${hoursSql("MAX(updated_at)")} AS h FROM enrichment_jobs`,
    );
    const hs = [b?.h, e?.h].filter((x): x is number => x != null).map(Number);
    const h = hs.length ? Math.min(...hs) : null;
    const stuck = Number(b?.stuck ?? 0);
    const status = worst([evalThreshold(h == null ? null : h / 24, F.pipelineBatchAgeDays), stuck > 0 ? "warn" : "ok"]);
    return {
      id: "data.pipeline", group: "Data freshness", label: "Last enrichment/pipeline batch", status,
      value: h == null ? "no activity recorded" : `${fmtAge(h)} ago`,
      detail: `Pipeline batch: ${b?.at ?? "none"} (${b?.batches ?? 0} batches); enrichment job: ${e?.at ?? "none"}.` +
        (stuck ? ` ${stuck} batch(es) running for over ${F.stuckBatchHours} h.` : ""),
    };
  });

  await safe("data.candidates", "Location candidates pending", async () => {
    const [r] = await q<{ n: number; oldest: string | null }>(
      "SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM location_candidates WHERE status = 'pending'",
    );
    const n = Number(r?.n ?? 0);
    metrics.candidatesPending = n;
    return {
      id: "data.candidates", group: "Data freshness", label: "Location candidates pending",
      status: evalThreshold(n, F.candidatesPending), value: fmtN(n),
      detail: n ? `Oldest from ${r?.oldest} UTC. Admin → Location review, or npm run locations:auto-approve.` : "Queue empty.",
    };
  });

  await safe("data.pins", "Pins on the map", async () => {
    const [r] = await q<{ n: number; total: number }>(
      "SELECT SUM(location_status <> 'pending') AS n, COUNT(*) AS total FROM projects",
    );
    const n = Number(r?.n ?? 0);
    metrics.pinsCount = n;
    const delta = prevPins == null ? "" : n === prevPins ? " (unchanged)" : ` (${n > prevPins ? "+" : ""}${fmtN(n - prevPins)} since last run)`;
    return {
      id: "data.pins", group: "Data freshness", label: "Pins on the map",
      status: evalCountTrend(n, prevPins, F.pins), value: `${fmtN(n)} of ${fmtN(Number(r?.total ?? 0))} projects${delta}`,
      detail: "Projects with location_status other than pending. A drop since the last run means pins were removed.",
    };
  });

  await safe("data.quality", "Quality scores", async () => {
    const [r] = await q<{ n: number; mean: number | null; h: number | null; b0: number; b20: number; b40: number; b60: number; b80: number }>(
      `SELECT COUNT(*) AS n, AVG(completeness_score) AS mean, ${hoursSql("MAX(computed_at)")} AS h,
              SUM(completeness_score < 20) AS b0, SUM(completeness_score BETWEEN 20 AND 39) AS b20,
              SUM(completeness_score BETWEEN 40 AND 59) AS b40, SUM(completeness_score BETWEEN 60 AND 79) AS b60,
              SUM(completeness_score >= 80) AS b80
       FROM project_quality`,
    );
    const [reg] = await q<{ n: number }>("SELECT COUNT(*) AS n FROM rera_registrations");
    const n = Number(r?.n ?? 0);
    const mean = r?.mean == null ? null : Math.round(Number(r.mean) * 100) / 100;
    const dist = { "0–19": Number(r?.b0 ?? 0), "20–39": Number(r?.b20 ?? 0), "40–59": Number(r?.b40 ?? 0), "60–79": Number(r?.b60 ?? 0), "80–100": Number(r?.b80 ?? 0) };
    metrics.qualityMean = mean;
    metrics.qualityScored = n;
    metrics.qualityDistribution = dist;
    const coverage = Number(reg?.n ?? 0) ? (n / Number(reg.n)) * 100 : null;
    const days = r?.h == null ? null : Number(r.h) / 24;
    return {
      id: "data.quality", group: "Data freshness", label: "Quality scores",
      status: n === 0 ? "fail" : worst([evalThreshold(days, F.qualityAgeDays), evalThreshold(coverage, F.qualityCoveragePct)]),
      value: n ? `mean ${mean} over ${fmtN(n)} projects` : "not scored",
      detail: `Distribution ${Object.entries(dist).map(([k, v]) => `${k}: ${fmtN(v)}`).join(", ")}. ` +
        `Coverage ${coverage == null ? "?" : coverage.toFixed(1)}% of registrations; scored ${fmtAge(r?.h == null ? null : Number(r.h))} ago (npm run quality:score).`,
    };
  });

  await safe("data.conflicts", "Open conflicts", async () => {
    const [a] = await q<{ n: number }>(
      "SELECT COUNT(*) AS n FROM conflict_log WHERE resolution IS NULL OR (resolution = 'manual' AND resolved_at IS NULL)",
    );
    const [b] = await q<{ n: number }>("SELECT COUNT(*) AS n FROM data_conflicts WHERE status = 'open'");
    const n = Number(a?.n ?? 0) + Number(b?.n ?? 0);
    metrics.openConflicts = n;
    return {
      id: "data.conflicts", group: "Data freshness", label: "Open conflicts",
      status: evalThreshold(n, F.openConflicts), value: fmtN(n),
      detail: `conflict_log unresolved or manual: ${fmtN(Number(a?.n ?? 0))}; data_conflicts open: ${fmtN(Number(b?.n ?? 0))}.`,
    };
  });

  await safe("data.failed_jobs", "Failed jobs (24 h)", async () => {
    const [p] = await q<{ n: number }>(
      "SELECT COUNT(*) AS n FROM pipeline_jobs WHERE status = 'failed' AND COALESCE(finished_at, started_at, created_at) >= UTC_TIMESTAMP() - INTERVAL 24 HOUR",
    );
    const [e] = await q<{ n: number }>(
      "SELECT COUNT(*) AS n FROM enrichment_jobs WHERE status = 'failed' AND updated_at >= UTC_TIMESTAMP() - INTERVAL 24 HOUR",
    );
    const n = Number(p?.n ?? 0) + Number(e?.n ?? 0);
    metrics.failedJobs24h = n;
    return {
      id: "data.failed_jobs", group: "Data freshness", label: "Failed jobs (24 h)",
      status: evalThreshold(n, F.failedJobs24h), value: fmtN(n),
      detail: `pipeline_jobs: ${fmtN(Number(p?.n ?? 0))}; enrichment_jobs: ${fmtN(Number(e?.n ?? 0))}. Re-queue in Admin → Pipeline.`,
    };
  });

  return { checks, metrics };
}

/* ---------- Backups ---------- */
function checkBackups(root: string, now: Date): Check {
  const dir = path.resolve(process.env.BACKUP_DIR ?? path.join(root, "backups"));
  const label = "Latest database backup";
  if (!existsSync(dir)) return { id: "backup.latest", group: "Backups", label, status: "fail", value: "no backup folder", detail: "Run npm run db:backup and schedule it daily." };
  const files = readdirSync(dir)
    .filter((f) => /\.sql\.gz$/.test(f))
    .map((f) => ({ f, s: statSync(path.join(dir, f)) }))
    .sort((a, b) => b.s.mtimeMs - a.s.mtimeMs);
  const latest = files[0];
  if (!latest) return { id: "backup.latest", group: "Backups", label, status: "fail", value: "no backups", detail: "Run npm run db:backup and schedule it daily." };
  const h = (now.getTime() - latest.s.mtimeMs) / 3_600_000;
  const mb = latest.s.size / 1_000_000;
  return {
    id: "backup.latest", group: "Backups", label,
    status: worst([evalThreshold(h, C.backups.ageHours), evalThreshold(latest.s.size, C.backups.minBytes)]),
    value: `${fmtAge(h)} old, ${mb.toFixed(1)} MB`,
    detail: `${latest.f} (${files.length} kept). Script: npm run db:backup (scripts/backup-db.mjs).`,
  };
}

/* ---------- Disk ---------- */
function checkDisk(root: string): Check[] {
  const targets = [
    { id: "disk.data", label: "Disk: data/", p: path.join(root, "data") },
    { id: "disk.uploads", label: "Disk: uploads", p: path.join(root, "apps", "web", "public", "uploads") },
  ];
  return targets.map((t) => {
    let p = t.p;
    while (!existsSync(p) && path.dirname(p) !== p) p = path.dirname(p);
    try {
      const s = statfsSync(p);
      const free = Number(s.bavail) * Number(s.bsize);
      const total = Number(s.blocks) * Number(s.bsize);
      const gb = free / 1e9;
      const pct = total ? (free / total) * 100 : null;
      return {
        id: t.id, group: "Disk" as const, label: t.label,
        status: worst([evalThreshold(gb, C.disk.freeGb), evalThreshold(pct, C.disk.freePct)]),
        value: `${gb.toFixed(1)} GB free (${pct == null ? "?" : pct.toFixed(0)}%)`,
        detail: path.relative(root, t.p) || ".",
      };
    } catch (e) {
      return { id: t.id, group: "Disk" as const, label: t.label, status: "warn" as const, value: "unknown", detail: errMsg(e) };
    }
  });
}

/* ---------- Logs ---------- */
function tail(file: string, bytes: number): string {
  const size = statSync(file).size;
  const fd = openSync(file, "r");
  try {
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    return buf.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

async function checkLogs(q: QueryFn | null, now: Date): Promise<Check[]> {
  const out: Check[] = [];
  const candidates = [process.env.MONITOR_APP_LOG, path.join(os.homedir(), ".pm2", "logs", "mmr-property-map-error.log")].filter(Boolean) as string[];
  const file = candidates.find((f) => existsSync(f));
  if (!file) {
    out.push({
      id: "logs.app", group: "Logs", label: "App error log", status: "ok", value: "no log file",
      detail: "No PM2 error log found (the dev server logs to its console). Set MONITOR_APP_LOG to scan a file.",
    });
  } else {
    const s = statSync(file);
    const recent = now.getTime() - s.mtimeMs < 24 * 3_600_000;
    const lines = recent ? tail(file, C.logs.tailBytes).split(/\r?\n/).filter((l) => /error|exception|unhandled/i.test(l)) : [];
    out.push({
      id: "logs.app", group: "Logs", label: "App error log",
      status: evalThreshold(lines.length, C.logs.appErrorLines),
      value: recent ? `${lines.length} error lines in the last ${C.logs.tailBytes / 1024} KB` : "no writes in 24 h",
      detail: `${path.basename(file)}${lines.length ? `; last: ${sanitizeError(lines.at(-1)!.slice(0, 200), process.env.DATABASE_URL)}` : ""}`,
    });
  }
  if (q) {
    try {
      const [a] = await q<{ n: number; last: string | null }>(
        `SELECT COUNT(*) AS n, MAX(action) AS last FROM audit_log
         WHERE (action LIKE '%fail%' OR action LIKE '%error%') AND created_at >= UTC_TIMESTAMP() - INTERVAL 24 HOUR`,
      );
      const n = Number(a?.n ?? 0);
      out.push({
        id: "logs.audit", group: "Logs", label: "Audit log failures (24 h)",
        status: evalThreshold(n, C.logs.auditFailures24h), value: fmtN(n), detail: n ? `e.g. ${a?.last}` : "No failure/error actions recorded.",
      });
      const [i] = await q<{ n: number }>("SELECT COUNT(*) AS n FROM imports WHERE status = 'failed' AND updated_at >= UTC_TIMESTAMP() - INTERVAL 7 DAY");
      const ni = Number(i?.n ?? 0);
      out.push({
        id: "logs.imports", group: "Logs", label: "Failed imports (7 days)",
        status: evalThreshold(ni, C.logs.failedImports7d), value: fmtN(ni), detail: "Admin → Imports.",
      });
    } catch (e) {
      out.push({ id: "logs.audit", group: "Logs", label: "Audit log failures (24 h)", status: "fail", value: "query failed", detail: errMsg(e) });
    }
  }
  return out;
}

/* ---------- Run ---------- */
export async function runMonitor(opts: { q: QueryFn; baseUrl?: string; trigger: string; root?: string }): Promise<MonitorReport> {
  const started = new Date();
  const root = opts.root ?? repoRoot();
  const baseUrl = (opts.baseUrl ?? C.app.defaultBaseUrl).replace(/\/+$/, "");

  const db = await checkDatabase(opts.q, root);
  const q = db.ok ? opts.q : null;
  let prevPins: number | null = null;
  if (q) {
    try {
      const [p] = await q<{ pins_count: number | null }>("SELECT pins_count FROM monitor_runs WHERE pins_count IS NOT NULL ORDER BY id DESC LIMIT 1");
      prevPins = p?.pins_count == null ? null : Number(p.pins_count);
    } catch {}
  }

  // External probes run in parallel with the (sequential) app probes; each target gets exactly one request.
  const [app, ext, ovp, fresh, logs] = await Promise.all([
    checkApp(q, baseUrl),
    checkExternal(),
    checkOverpass(root),
    q ? checkFreshness(q, prevPins) : Promise.resolve({ checks: [] as Check[], metrics: {} }),
    checkLogs(q, started),
  ]);

  const checks = [...db.checks, ...app, ...ext, ...ovp.checks, ...fresh.checks, checkBackups(root, started), ...checkDisk(root), ...logs];
  const statuses = checks.map((c) => c.status);
  const finished = new Date();
  return {
    startedAt: started.toISOString(),
    finishedAt: finished.toISOString(),
    durationMs: finished.getTime() - started.getTime(),
    trigger: opts.trigger,
    baseUrl,
    database: maskDbUrl(process.env.DATABASE_URL),
    overall: worst(statuses),
    counts: countStatuses(statuses),
    checks,
    metrics: {
      pinsCount: null, qualityMean: null, qualityScored: null, qualityDistribution: null,
      candidatesPending: null, openConflicts: null, failedJobs24h: null,
      ...fresh.metrics,
      overpassUp: ovp.up,
      migrationsApplied: db.applied,
    },
  };
}
