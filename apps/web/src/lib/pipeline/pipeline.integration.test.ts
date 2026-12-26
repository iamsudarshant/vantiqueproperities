/**
 * Orchestrator against a real, disposable database with FAKE adapters (no network).
 * Runs only with PIPELINE_TEST_DATABASE_URL or TEST_DATABASE_URL, whose database name must end with _test (it is
 * recreated and migrated with scripts/migrate.ts), e.g.
 *   PIPELINE_TEST_DATABASE_URL=postgres://vpapp:vpapp_local@127.0.0.1:5433/vpapp_pipeline_test npx vitest run src/lib/pipeline
 */
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { resetTestDatabase } from "@/test/pg-test-db";
import type { RowDataPacket } from "@/lib/pg-compat";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PipelineAgent } from "./agent";
import { emptyHandOff, istIso } from "./contract";

const TEST_URL = process.env.PIPELINE_TEST_DATABASE_URL ?? process.env.TEST_DATABASE_URL;

const REGS = [
  // rera_id, name, developer, status, type, units
  ["P51800046272", "SUSHANKU AVENUE 36", 1, "ongoing_extended", "residential", 277],
  ["P51800000001", "ALPHA TOWERS", 1, "ongoing", "residential", 120],
  ["P51800000002", "BETA PLAZA", 2, "completed", "commercial", 40],
  ["P51800000003", "GAMMA PLOTS", 2, "lapsed", "plotted", 60],
  ["P51800000004", "DELTA HEIGHTS", 2, "deregistered", "residential", 80],
  ["PR1234567890123", "EPSILON HOMES", 1, "ongoing", "residential", 90],
] as const;

describe.skipIf(!TEST_URL)("pipeline orchestrator (integration)", () => {
  let db: typeof import("../db");
  let agentMod: typeof import("./agent");
  let planner: typeof import("./planner");
  let orch: typeof import("./orchestrator");
  let exportsMod: typeof import("./exports");
  let provenance: typeof import("./provenance");
  let queue: typeof import("./queue");
  let dataDir: string;

  const q = async <T = RowDataPacket>(sql: string, p: unknown[] = []) => (await db.pool().query<RowDataPacket[]>(sql, p))[0] as T[];
  const prov = (confidence = 0.9, method: "html" | "api" | "import" = "html") => ({
    source_name: "test source", source_url: "https://example.test/x", fetched_at: istIso(), confidence, extraction_method: method,
  });

  beforeAll(async () => {
    await resetTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.AUTH_SECRET ??= "integration-test-secret-0123456789abcdef";
    dataDir = mkdtempSync(path.join(os.tmpdir(), "pipeline-test-"));
    process.env.PIPELINE_DATA_DIR = dataDir;
    delete process.env.S3_ENDPOINT;

    db = await import("../db");
    agentMod = await import("./agent");
    planner = await import("./planner");
    orch = await import("./orchestrator");
    exportsMod = await import("./exports");
    provenance = await import("./provenance");
    queue = await import("./queue");

    // The expectations were written against the source registry as of migration 012: drop the rows added later.
    await db.pool().query("DELETE FROM source_registry WHERE code NOT IN (?)", [[
      "askrera_csv", "maharera_portal", "maharera_documents", "mca", "ecourts", "bombay_hc", "nclt_ibbi", "consumer_commission",
      "maharera_complaints", "listing_portals", "developer_site", "osm", "wikidata", "igr", "internal_entity_resolver", "internal_qa",
    ]]);
    await db.pool().query(
      `INSERT INTO developers (id, legal_name, normalized_name, slug) VALUES
       (1, 'SUSHANKU REALTY PRIVATE LIMITED', 'sushanku realty private limited', 'sushanku-realty'),
       (2, 'BETA BUILDERS LLP', 'beta builders llp', 'beta-builders')`,
    );
    for (const [id, nm, dev, status, type, units] of REGS) {
      await db.pool().query(
        `INSERT INTO rera_registrations (rera_id, registered_name, developer_id, promoter_name_raw, project_type, status, source_id, snapshot_as_of, total_units, original_completion, proposed_completion)
         VALUES (?, ?, ?, ?, ?, ?, 1, '2026-11-14', ?, '2025-12-31', '2026-11-30')`,
        [id, nm, dev, dev === 1 ? "SUSHANKU REALTY PRIVATE LIMITED" : "BETA BUILDERS LLP", type, status, units],
      );
    }
  }, 180_000);

  afterAll(async () => {
    agentMod?.clearAgents();
    await db?.pool().end();
  });

  it("plans phase 0 idempotently, in priority order, and writes rejects", async () => {
    const r = await planner.planPhase({ phase: 0, reraIds: [...REGS.map((x) => x[0]), "p51800046272", "BAD-ID", "P59999999999"] });
    expect(r.projects).toBe(6);
    expect(r.promoters).toBe(2);
    expect(r.rejects.map((x) => x.reason).sort()).toEqual(["duplicate", "invalid_format", "not_in_registry"]);
    expect(r.rejectsPath && existsSync(r.rejectsPath)).toBe(true);
    expect(readFileSync(r.rejectsPath!, "utf8")).toMatch(/BAD-ID,invalid_format/);
    expect(r.batches).toHaveLength(1);
    const [{ n }] = await q<{ n: number }>("SELECT COUNT(*) AS n FROM pipeline_jobs WHERE phase = 0");
    expect(Number(n)).toBe(r.jobsNew);
    // Promoter-level sources are planned once per developer.
    const mca = await q<{ entity_type: string; entity_id: string }>("SELECT entity_type, entity_id FROM pipeline_jobs WHERE phase = 0 AND source = 'mca' ORDER BY entity_id");
    expect(mca).toEqual([{ entity_type: "promoter", entity_id: "1" }, { entity_type: "promoter", entity_id: "2" }]);

    const again = await planner.planPhase({ phase: 0, reraIds: REGS.map((x) => x[0]) });
    expect(again.jobsNew).toBe(0);
    expect(again.batches).toHaveLength(0);
    expect(again.jobsExisting).toBe(r.jobsNew);
  });

  it("dry run decides without writing", async () => {
    const before = await q("SELECT status, COUNT(*) AS n FROM pipeline_jobs GROUP BY status");
    const r = await orch.runPhase({ phase: 0, dryRun: true });
    expect(r.dryRun).toBe(true);
    expect(r.gated.manual_queue).toBeGreaterThan(0);
    expect(await q("SELECT status, COUNT(*) AS n FROM pipeline_jobs GROUP BY status")).toEqual(before);
  });

  it("gates on source_registry, runs adapters, persists with provenance, retries and checkpoints", async () => {
    let osmCalls = 0;
    // Deterministic order for the reference project: the registry value is committed before the site's competing value.
    const registryWritten = async () => {
      for (let i = 0; i < 400; i++) {
        const r = await q("SELECT 1 FROM field_provenance WHERE entity_type = 'rera_project_details' AND entity_id = 'P51800046272' AND field_name = 'land_area_sqm'");
        if (r.length) return;
        await new Promise((res) => setTimeout(res, 25));
      }
      throw new Error("registry value was never written");
    };
    const agents: PipelineAgent[] = [
      {
        // Registry source (MahaRERA family): fills details and a building row set.
        code: "A", phase: 0, source: "askrera_csv", entityType: "rera", name: "fake registry", parserVersion: "t1",
        expectedFields: { project: ["land_area_sqm", "cts_survey_no"] },
        run: async (t) => {
          if (t.entityId !== "P51800046272") return emptyHandOff(t.taskId, "not_found", { notes: "checked fake registry" });
          return {
            ...emptyHandOff(t.taskId, "done"),
            records: {
              project: [{ rera_no: t.entityId, land_area_sqm: 1487.32, cts_survey_no: "268A/1", _provenance: prov(1, "import") }],
              building: [{ building_name: "Building 1", sanctioned_floors: 23, habitable_floors: 22, residential_units: 273, non_residential_units: 4, total_units: 277, _provenance: prov(1, "import") }],
            },
          };
        },
      },
      {
        // Non-MahaRERA source disagreeing on regulated fields; also stores raw evidence.
        code: "G", phase: 0, source: "developer_site", entityType: "rera", name: "fake site",
        run: async (t, ctx) => {
          if (t.entityId === "P51800046272") await registryWritten();
          const p = await ctx.saveEvidence({ body: `<html>${t.entityId}</html>`, ext: "html" });
          return {
            ...emptyHandOff(t.taskId, "done"),
            raw_evidence_paths: [p],
            records: {
              project: [{ land_area_sqm: 1500, address_line: "S.V. Road, Goregaon West", unknown_field: 1, _provenance: prov(0.6) }],
              rera_registrations: [{ total_units: 999, _provenance: prov(0.99) }],
            },
          };
        },
      },
      {
        // Throws on the first attempt (retried with backoff), then succeeds.
        code: "H", phase: 0, source: "osm", entityType: "rera", name: "flaky osm",
        run: async (t) => {
          osmCalls++;
          if (osmCalls === 1) throw new Error("boom");
          return emptyHandOff(t.taskId, "not_found", { notes: "checked osm within 2 km" });
        },
      },
      {
        // Violates the contract (wrong task id) → failed, not retried.
        code: "H", phase: 0, source: "wikidata", entityType: "rera", name: "bad contract",
        run: async (t) => emptyHandOff(`${t.taskId}x`, "not_found", { notes: "x" }),
      },
      {
        // Licensed: runs only with the credential env var.
        code: "D", phase: 0, source: "mca", entityType: "promoter", name: "fake mca",
        run: async (t) => ({ ...emptyHandOff(t.taskId, "done"), records: { promoter: [{ promoter_type: "company", company_status: "Active", _provenance: prov(0.95, "api") }] } }),
      },
      {
        // Manual-only source: must never run even though an adapter exists.
        code: "A", phase: 0, source: "maharera_portal", entityType: "rera", name: "never",
        run: async () => {
          throw new Error("manual_only source was run");
        },
      },
    ];
    for (const a of agents) agentMod.registerAgent(a);

    const reports: string[] = [];
    const r = await orch.runPhase({ phase: 0, env: { PIPELINE_CREDENTIAL_MCA: "test-key" }, onReport: (_x, t) => reports.push(t) });
    expect(r.stoppedBy).not.toBe("entry_not_met");
    const status = async (src: string) => (await q<{ status: string; n: number }>("SELECT status, COUNT(*) AS n FROM pipeline_jobs WHERE phase = 0 AND source = ? GROUP BY status", [src])).map((x) => `${x.status}:${x.n}`).sort();

    expect(await status("maharera_portal")).toEqual(["manual_queue:6"]);
    expect(await status("ecourts")).toEqual(["blocked_captcha:2"]);
    expect(await status("listing_portals")).toEqual(["skipped_policy:6"]);
    expect(await status("internal_qa")).toEqual(["queued:6"]); // held: no adapter
    expect(await status("mca")).toEqual(["done:2"]);
    expect(await status("wikidata")).toEqual(["failed:6"]);
    expect(await status("askrera_csv")).toEqual(["done:1", "not_found:5"]);
    // osm: first call threw → that job waits for its retry; the rest finished.
    expect(await status("osm")).toEqual(["not_found:5", "queued:1"]);
    const [retry] = await q<{ attempts: number; error_code: string; future: number }>(
      "SELECT attempts, error_code, run_after > UTC_TIMESTAMP() AS future FROM pipeline_jobs WHERE phase = 0 AND source = 'osm' AND status = 'queued'",
    );
    expect(retry).toMatchObject({ attempts: 1, error_code: "unhandled_exception", future: 1 });

    // MahaRERA wins: the site's land area and total_units were not applied; conflicts logged as maharera_wins.
    const [det] = await q<{ land_area_sqm: string; cts_survey_no: string; address_line: string }>("SELECT land_area_sqm, cts_survey_no, address_line FROM rera_project_details WHERE rera_id = 'P51800046272'");
    expect(Number(det.land_area_sqm)).toBe(1487.32);
    expect(det.address_line).toBe("S.V. Road, Goregaon West");
    const [reg] = await q<{ total_units: number }>("SELECT total_units FROM rera_registrations WHERE rera_id = 'P51800046272'");
    expect(Number(reg.total_units)).toBe(277);
    const conf = await q<{ field: string; resolution: string }>("SELECT field, resolution FROM conflict_log WHERE entity_id = 'P51800046272' ORDER BY field");
    expect(conf.filter((c) => c.resolution === "maharera_wins").map((c) => c.field).sort()).toEqual(["land_area_sqm", "total_units"]);
    // Building row set and provenance with numeric confidence + method.
    const [b] = await q<{ n: number }>("SELECT COUNT(*) AS n FROM rera_buildings WHERE rera_id = 'P51800046272'");
    expect(Number(b.n)).toBe(1);
    const fp = await q<{ field_name: string; confidence_score: string; extraction_method: string; source_name: string; is_current: number }>(
      "SELECT field_name, confidence_score, extraction_method, source_name, is_current FROM field_provenance WHERE entity_type = 'rera_project_details' AND entity_id = 'P51800046272' AND field_name = 'land_area_sqm' ORDER BY id",
    );
    expect(fp.map((f) => [Number(f.confidence_score), f.extraction_method, f.is_current])).toEqual([[1, "import", 1], [0.6, "html", 0]]);
    // Licensed promoter enrichment applied to developers.
    const [dev] = await q<{ company_status: string }>("SELECT company_status FROM developers WHERE id = 1");
    expect(dev.company_status).toBe("Active");
    // Raw evidence: file + row with sha256.
    const ev = await q<{ path: string; sha256: string }>("SELECT path, sha256 FROM raw_evidence WHERE source = 'developer_site' AND entity_id = 'P51800046272'");
    expect(ev).toHaveLength(1);
    expect(ev[0].path).toMatch(/^raw\/developer_site\/P51800046272\/\d{8}T\d{6}\.\d{3}IST\.html$/);
    expect(existsSync(path.join(dataDir, ...ev[0].path.split("/")))).toBe(true);
    // Contract violation recorded with detail, attempts not retried.
    const [bad] = await q<{ error_code: string; attempts: number }>("SELECT error_code, attempts FROM pipeline_jobs WHERE phase = 0 AND source = 'wikidata' LIMIT 1");
    expect(bad).toEqual({ error_code: "contract_violation", attempts: 1 });
    // The batch is checkpointed as in progress (a retry is pending) and a report was produced.
    expect(reports.join("\n")).toMatch(/Phase 0 · batch 1\/1/);
    const [batch] = await q<{ status: string; stats_json: string }>("SELECT status, stats_json FROM pipeline_batches WHERE phase = 0");
    expect(batch.status).toBe("running");
    expect(JSON.parse(batch.stats_json).progress.total).toBeGreaterThan(0);

    // Retry becomes due → next run finishes the batch and writes the final checkpoint.
    await db.pool().query("UPDATE pipeline_jobs SET run_after = UTC_TIMESTAMP() - INTERVAL 1 SECOND WHERE phase = 0 AND source = 'osm' AND status = 'queued'");
    const r2 = await orch.runPhase({ phase: 0, env: { PIPELINE_CREDENTIAL_MCA: "test-key" } });
    expect(r2.dispatched).toBe(1);
    expect(await status("osm")).toEqual(["not_found:6"]);
    const [done] = await q<{ status: string; stats_json: string }>("SELECT status, stats_json FROM pipeline_batches WHERE phase = 0");
    expect(done.status).toBe("done");
    const final = JSON.parse(done.stats_json);
    expect(final.final.awaiting_adapter_by_source).toEqual({ internal_entity_resolver: 6, internal_qa: 6 });
    expect(final.events.unhandled_exceptions).toBe(1);
    expect(final.run.adapters.length).toBe(6);
    expect(r2.exit?.met).toBe(false);
  });

  it("protects verified values and writes history before an overwrite", async () => {
    const conn = await db.pool().getConnection();
    try {
      const base = { entityType: "rera_project_details", entityId: "P51800000001", field: "village", source: "developer_site",
        target: { table: "rera_project_details" as const, keyColumn: "rera_id" as const, keyValue: "P51800000001", column: "village" } };
      expect((await provenance.writeField(conn, { ...base, value: "Old address", provenance: prov(0.95) })).action).toBe("insert");
      const low = await provenance.writeField(conn, { ...base, value: "Other address", provenance: prov(0.6) });
      expect(low.action).toBe("keep_verified");
      const [c] = await q<{ resolution: string | null }>("SELECT resolution FROM conflict_log WHERE id = ?", [low.conflictId]);
      expect(c.resolution).toBeNull();
      const hi = await provenance.writeField(conn, { ...base, value: "New address", provenance: prov(0.97) });
      expect(hi.action).toBe("overwrite");
      const [h] = await q<{ old_value: string; new_value: string }>("SELECT old_value, new_value FROM record_history WHERE id = ?", [hi.historyId]);
      expect(h).toEqual({ old_value: "Old address", new_value: "New address" });
      const [row] = await q<{ village: string }>("SELECT village FROM rera_project_details WHERE rera_id = 'P51800000001'");
      expect(row.village).toBe("New address");
    } finally {
      conn.release();
    }
  });

  it("halts on the stop rule and needs a recorded human decision", async () => {
    agentMod.clearAgents();
    agentMod.registerAgent({
      code: "A", phase: 1, source: "askrera_csv", entityType: "rera", name: "always fails",
      run: async (t) => emptyHandOff(t.taskId, "failed", { error_code: "parse_error" }),
    });
    await planner.planPhase({ phase: 1, reraIds: ["P51800000001", "P51800046272"], sources: ["askrera_csv"] });
    await planner.planPhase({ phase: 1, reraIds: ["P51800000002", "P51800000003"], sources: ["askrera_csv"] });
    // Last attempt: failures are final in this run.
    await db.pool().query("UPDATE pipeline_jobs SET attempts = 2 WHERE phase = 1");
    const blocked = await orch.runPhase({ phase: 1 });
    expect(blocked.stoppedBy).toBe("entry_not_met");

    const r = await orch.runPhase({ phase: 1, forceEntry: true, actor: "test" });
    expect(r.stoppedBy).toBe("halted");
    expect(r.halted?.reasons[0]).toMatch(/askrera_csv: failure rate 100%/);
    const stop = await orch.pendingStop();
    expect(stop?.batchNo).toBe(2);
    expect((await orch.runPhase({ phase: 1, forceEntry: true })).stoppedBy).toBe("stop_pending");
    await orch.acknowledgeStop(stop!.batchId, "Parser fixed; continue.", "test");
    expect(await orch.pendingStop()).toBeNull();
    expect(await queue.requeue(1)).toBe(4);
  });

  it("exports the manual-review queue and the pilot report", async () => {
    const csv = await exportsMod.manualQueueCsv();
    const lines = csv.trim().split("\r\n");
    expect(lines[0]).toMatch(/^kind,id,phase/);
    const [{ n }] = await q<{ n: number }>("SELECT COUNT(*) AS n FROM pipeline_jobs WHERE status IN ('manual_queue','blocked_captcha','blocked_auth')");
    expect(lines.filter((l) => l.startsWith("job,")).length).toBe(Number(n));
    expect(lines.some((l) => l.includes(",maharera_portal,manual_only,"))).toBe(true);
    expect(lines.some((l) => l.startsWith("conflict,"))).toBe(true);
    const md = await exportsMod.pilotReport();
    expect(md).toMatch(/# Pilot report/);
    expect(md).toMatch(/Exit criteria NOT met/);
    expect(md).toMatch(/\| Land area \(sqm\) \| 1487\.32 \| 1487\.32 \| yes \|/);
    const files = await exportsMod.writeProgressSummary();
    expect(files.every((f) => existsSync(f))).toBe(true);
  });
});
