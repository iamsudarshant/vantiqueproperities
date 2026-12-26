import { describe, expect, it } from "vitest";
import { MONITOR_CONFIG } from "./config";
import { ageHours, countStatuses, evalCountTrend, evalHttp, evalThreshold, maskDbUrl, sanitizeError, worst } from "./evaluate";

describe("evalThreshold", () => {
  const above = { direction: "above" as const, warn: 10, fail: 100 };
  const below = { direction: "below" as const, warn: 5, fail: 1 };

  it("larger is worse: boundaries are exclusive", () => {
    expect(evalThreshold(0, above)).toBe("ok");
    expect(evalThreshold(10, above)).toBe("ok");
    expect(evalThreshold(10.01, above)).toBe("warn");
    expect(evalThreshold(100, above)).toBe("warn");
    expect(evalThreshold(101, above)).toBe("fail");
  });

  it("smaller is worse", () => {
    expect(evalThreshold(50, below)).toBe("ok");
    expect(evalThreshold(5, below)).toBe("ok");
    expect(evalThreshold(4.9, below)).toBe("warn");
    expect(evalThreshold(0.5, below)).toBe("fail");
  });

  it("null levels are disabled", () => {
    expect(evalThreshold(1e9, { direction: "above", warn: 10, fail: null })).toBe("warn");
    expect(evalThreshold(1e9, { direction: "above", warn: null, fail: null })).toBe("ok");
  });

  it("missing values get ifMissing (default warn)", () => {
    expect(evalThreshold(null, above)).toBe("warn");
    expect(evalThreshold(undefined, above, "fail")).toBe("fail");
    expect(evalThreshold(Number.NaN, above, "ok")).toBe("ok");
  });

  it("warn > 0 means any occurrence warns (failed jobs)", () => {
    expect(evalThreshold(0, MONITOR_CONFIG.freshness.failedJobs24h)).toBe("ok");
    expect(evalThreshold(1, MONITOR_CONFIG.freshness.failedJobs24h)).toBe("warn");
    expect(evalThreshold(51, MONITOR_CONFIG.freshness.failedJobs24h)).toBe("fail");
  });

  it("backup age thresholds", () => {
    expect(evalThreshold(20, MONITOR_CONFIG.backups.ageHours)).toBe("ok");
    expect(evalThreshold(30, MONITOR_CONFIG.backups.ageHours)).toBe("warn");
    expect(evalThreshold(80, MONITOR_CONFIG.backups.ageHours)).toBe("fail");
  });
});

describe("worst / countStatuses", () => {
  it("picks the most severe", () => {
    expect(worst([])).toBe("ok");
    expect(worst(["ok", "warn", "ok"])).toBe("warn");
    expect(worst(["warn", "fail", "ok"])).toBe("fail");
  });
  it("counts", () => {
    expect(countStatuses(["ok", "ok", "fail"])).toEqual({ ok: 2, warn: 0, fail: 1 });
  });
});

describe("evalHttp", () => {
  const t = { latencyWarnMs: 1000, latencyFailMs: 5000 };
  it("fails on network error and HTTP errors", () => {
    expect(evalHttp(null, 10, t)).toBe("fail");
    expect(evalHttp(404, 10, t)).toBe("fail");
    expect(evalHttp(503, 10, t)).toBe("fail");
  });
  it("grades latency for 2xx/3xx", () => {
    expect(evalHttp(200, 300, t)).toBe("ok");
    expect(evalHttp(301, 300, t)).toBe("ok");
    expect(evalHttp(200, 2000, t)).toBe("warn");
    expect(evalHttp(200, 6000, t)).toBe("fail");
  });
});

describe("evalCountTrend (pins)", () => {
  const t = MONITOR_CONFIG.freshness.pins;
  it("growth or no history is ok", () => {
    expect(evalCountTrend(19, null, t)).toBe("ok");
    expect(evalCountTrend(25, 19, t)).toBe("ok");
    expect(evalCountTrend(19, 19, t)).toBe("ok");
  });
  it("small drop warns, large drop fails", () => {
    expect(evalCountTrend(990, 1000, t)).toBe("warn");
    expect(evalCountTrend(900, 1000, t)).toBe("fail");
  });
  it("zero warns", () => {
    expect(evalCountTrend(0, null, t)).toBe("warn");
    expect(evalCountTrend(0, 10, t)).toBe("fail");
    expect(evalCountTrend(null, 10, t)).toBe("warn");
  });
});

describe("ageHours", () => {
  const now = new Date("2026-11-17T12:00:00Z");
  it("treats MySQL datetimes as UTC", () => {
    expect(ageHours("2026-11-17 10:00:00", now)).toBe(2);
    expect(ageHours("2026-11-16T12:00:00Z", now)).toBe(24);
    expect(ageHours(null, now)).toBeNull();
    expect(ageHours("garbage", now)).toBeNull();
  });
});

describe("secret masking", () => {
  const url = "mysql://appuser:s3cr3t@db.local:3306/vpapp_mmr";
  it("masks the DB URL", () => {
    expect(maskDbUrl(url)).toBe("mysql://***@db.local:3306/vpapp_mmr");
    expect(maskDbUrl(undefined)).toBe("(not set)");
  });
  it("strips user, password and URLs from errors", () => {
    const msg = sanitizeError(`Access denied for user 'appuser'@'10.0.0.1' (using password: s3cr3t) at ${url}`, url);
    expect(msg).not.toContain("s3cr3t");
    expect(msg).not.toContain("'appuser'@");
    expect(msg).toContain("mysql://***@db.local:3306/vpapp_mmr");
  });
});
