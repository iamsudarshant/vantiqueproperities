/**
 * Pure threshold evaluation for the monitoring layer (no I/O; unit-tested in evaluate.test.ts).
 */
export type Status = "ok" | "warn" | "fail";

/** `above`: larger values are worse (age, error count). `below`: smaller values are worse (free disk). */
export type Threshold = { direction: "above" | "below"; warn?: number | null; fail?: number | null };

const RANK: Record<Status, number> = { ok: 0, warn: 1, fail: 2 };

/**
 * Status of a numeric value against a threshold. Boundaries are exclusive: a value equal to `warn` is still ok
 * (above) — "warn when more than N". A missing value (null/NaN) gets `ifMissing` (default warn: unknown is not ok).
 */
export function evalThreshold(value: number | null | undefined, t: Threshold, ifMissing: Status = "warn"): Status {
  if (value == null || Number.isNaN(value)) return ifMissing;
  if (t.direction === "above") {
    if (t.fail != null && value > t.fail) return "fail";
    if (t.warn != null && value > t.warn) return "warn";
    return "ok";
  }
  if (t.fail != null && value < t.fail) return "fail";
  if (t.warn != null && value < t.warn) return "warn";
  return "ok";
}

export function worst(statuses: Status[]): Status {
  return statuses.reduce<Status>((a, s) => (RANK[s] > RANK[a] ? s : a), "ok");
}

export function countStatuses(statuses: Status[]): Record<Status, number> {
  const c: Record<Status, number> = { ok: 0, warn: 0, fail: 0 };
  for (const s of statuses) c[s]++;
  return c;
}

export type HttpThreshold = { latencyWarnMs: number; latencyFailMs: number };

/** HTTP probe: network error or non-2xx/3xx → fail; otherwise latency decides. */
export function evalHttp(httpStatus: number | null, latencyMs: number | null, t: HttpThreshold): Status {
  if (httpStatus == null || httpStatus < 200 || httpStatus >= 400) return "fail";
  return evalThreshold(latencyMs, { direction: "above", warn: t.latencyWarnMs, fail: t.latencyFailMs });
}

export type TrendThreshold = { warnDropPct: number; failDropPct: number; warnIfZero: boolean };

/**
 * A count that should only grow (published pins). Any drop beyond `warnDropPct` % since the previous run warns;
 * beyond `failDropPct` % fails (likely data loss). Zero warns when `warnIfZero`.
 */
export function evalCountTrend(current: number | null, previous: number | null, t: TrendThreshold): Status {
  if (current == null) return "warn";
  let s: Status = current === 0 && t.warnIfZero ? "warn" : "ok";
  if (previous != null && previous > 0 && current < previous) {
    const dropPct = ((previous - current) / previous) * 100;
    s = worst([s, evalThreshold(dropPct, { direction: "above", warn: t.warnDropPct, fail: t.failDropPct })]);
  }
  return s;
}

/** Age in hours between an ISO/MySQL UTC datetime string and `now` (null when missing/unparseable). */
export function ageHours(utc: string | null | undefined, now: Date = new Date()): number | null {
  if (!utc) return null;
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(utc) ? utc : `${utc.replace(" ", "T")}Z`;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : (now.getTime() - t) / 3_600_000;
}

/** Masks credentials in a database URL: mysql://user:pass@host:3306/db → mysql://***@host:3306/db. */
export function maskDbUrl(url: string | undefined | null): string {
  if (!url) return "(not set)";
  try {
    const u = new URL(url);
    return `${u.protocol}//***@${u.hostname}${u.port ? `:${u.port}` : ""}${u.pathname}`;
  } catch {
    return "(unparseable)";
  }
}

/** Removes a DB user / password / URL from an error message before it is stored or shown. */
export function sanitizeError(msg: string, dbUrl?: string | null): string {
  let out = msg;
  if (dbUrl) {
    out = out.split(dbUrl).join(maskDbUrl(dbUrl));
    try {
      const u = new URL(dbUrl);
      const user = decodeURIComponent(u.username);
      const pass = decodeURIComponent(u.password);
      if (pass) out = out.split(pass).join("***");
      if (user) out = out.replace(new RegExp(`'${user.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}'@`, "g"), "'***'@");
    } catch {}
  }
  return out.replace(/mysql:\/\/[^\s@]+@/g, "mysql://***@").slice(0, 500);
}
