import { describe, expect, it } from "vitest";
import { emptyHandOff, istIso, parseHandOff, parseTaskId, taskId, toUtcSql, type HandOff } from "./contract";

const prov = { source_name: "MahaRERA project page", source_url: "https://maharerait.maharashtra.gov.in/x", fetched_at: "2026-11-17T15:04:05+05:30", confidence: 1, extraction_method: "html" };
const good = (): HandOff => ({
  task_id: "phase1:P51800046272:maharera_portal",
  status: "done",
  records: { project: [{ land_area_sqm: 1487.32, cts_survey_no: "268A/1", _provenance: { ...prov, extraction_method: "html" } }] },
  conflicts: [],
  raw_evidence_paths: ["raw/maharera_portal/P51800046272/20261117T150405.000IST.html"],
  error_code: null,
  notes: "",
});

describe("hand-off contract", () => {
  it("accepts a valid hand-off", () => {
    const r = parseHandOff(good(), "phase1:P51800046272:maharera_portal");
    expect(r.ok).toBe(true);
  });

  it("rejects a task_id that does not match the dispatched task", () => {
    const r = parseHandOff(good(), "phase1:P51800046272:askrera_csv");
    expect(r.ok).toBe(false);
  });

  it("requires _provenance on every record with IST timestamps and 0–1 confidence", () => {
    const h = good() as unknown as { records: { project: Record<string, unknown>[] } };
    delete h.records.project[0]._provenance;
    expect(parseHandOff(h).ok).toBe(false);

    const utc = good();
    utc.records.project[0]._provenance.fetched_at = "2026-11-17T09:34:05Z";
    const r = parseHandOff(utc);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/IST/);

    const hi = good();
    hi.records.project[0]._provenance.confidence = 1.2;
    expect(parseHandOff(hi).ok).toBe(false);

    const m = good() as unknown as { records: { project: { _provenance: { extraction_method: string } }[] } };
    m.records.project[0]._provenance.extraction_method = "scrape";
    expect(parseHandOff(m).ok).toBe(false);
  });

  it("rejects unknown top-level keys and bad field names", () => {
    expect(parseHandOff({ ...good(), extra: 1 }).ok).toBe(false);
    const h = good() as unknown as { records: { project: Record<string, unknown>[] } };
    h.records.project[0]["Land Area"] = 1;
    expect(parseHandOff(h).ok).toBe(false);
  });

  it("enforces status rules", () => {
    expect(parseHandOff({ ...good(), status: "failed" }).ok).toBe(false); // no error_code
    expect(parseHandOff({ ...good(), status: "failed", error_code: "parse_error", records: {} }).ok).toBe(true);
    expect(parseHandOff({ ...good(), records: {} }).ok).toBe(false); // done without records
    expect(parseHandOff(emptyHandOff("phase1:P51800046272:maharera_portal", "not_found")).ok).toBe(false); // notes required
    expect(parseHandOff(emptyHandOff("phase1:P51800046272:maharera_portal", "not_found", { notes: "checked maharera_portal" })).ok).toBe(true);
    expect(parseHandOff({ ...good(), status: "blocked_captcha", error_code: "captcha" }).ok).toBe(false); // records on a blocked task
    expect(parseHandOff(emptyHandOff("phase1:P51800046272:maharera_portal", "blocked_captcha", { error_code: "captcha_shown" })).ok).toBe(true);
  });

  it("all six statuses are valid values", () => {
    for (const s of ["done", "partial", "not_found", "failed", "blocked_captcha", "blocked_auth"] as const) {
      const h = s === "done" || s === "partial" ? { ...good(), status: s } : emptyHandOff(good().task_id, s, { error_code: "x", notes: "checked" });
      expect(parseHandOff(h).ok, s).toBe(true);
    }
  });

  it("validates conflicts", () => {
    const c = { entity: "rera_registration", entity_id: "P51800046272", field: "total_units", value_a: 277, source_a: "maharera_portal", value_b: 280, source_b: "listing_portals", resolution: "maharera_wins" };
    expect(parseHandOff({ ...good(), conflicts: [c] }).ok).toBe(true);
    expect(parseHandOff({ ...good(), conflicts: [{ ...c, resolution: "guess" }] }).ok).toBe(false);
  });
});

describe("time and task ids", () => {
  it("formats IST and converts back to UTC for DATETIME", () => {
    const d = new Date("2026-11-17T09:34:05.123Z");
    expect(istIso(d)).toBe("2026-11-17T15:04:05.123+05:30");
    expect(toUtcSql(istIso(d))).toBe("2026-11-17 09:34:05");
  });

  it("builds and parses task ids", () => {
    expect(taskId(0, "P51800046272", "askrera_csv")).toBe("phase0:P51800046272:askrera_csv");
    expect(parseTaskId("phase3:6317:mca")).toEqual({ phase: 3, entityId: "6317", source: "mca" });
    expect(parseTaskId("p3:6317:mca")).toBeNull();
  });
});
