/**
 * Entity resolver + corporate registry store against a real database.
 * Runs only with ENTITIES_TEST_DATABASE_URL or TEST_DATABASE_URL (database name must end with _test; it is recreated).
 *   ENTITIES_TEST_DATABASE_URL=postgres://vpapp:vpapp_local@127.0.0.1:5433/vpapp_entities_test npx vitest run src/lib/entities
 */
import { createPool, type Pool, type RowDataPacket } from "@/lib/pg-compat";
import { resetTestDatabase } from "@/test/pg-test-db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLicensedProvider, createManualProvider } from "./registry";
import { runResolution } from "./resolve-db";
import { addCharge, applyRegistryResult, removeDirector, saveCorporateFields, upsertDirector, type WriteMeta } from "./store";

const TEST_URL = process.env.ENTITIES_TEST_DATABASE_URL ?? process.env.TEST_DATABASE_URL;

describe.skipIf(!TEST_URL)("entity resolution + registry store (integration)", () => {
  let pool: Pool;
  let userId: number;
  const dev: Record<string, number> = {};
  const meta = (): WriteMeta => ({ sourceNote: "MCA master data PDF, downloaded 2026-11-17", confidence: 0.95, method: "manual", userId, sourceCode: "admin_entry" });
  const one = async (sql: string, params: unknown[] = []) => (await pool.query<RowDataPacket[]>(sql, params))[0][0];

  beforeAll(async () => {
    await resetTestDatabase(TEST_URL);
    pool = createPool(TEST_URL!, { connectionLimit: 4 });

    const [u] = await pool.query<import("@/lib/pg-compat").ResultSetHeader>("INSERT INTO users (email, role) VALUES ('editor@example.test', 'editor')");
    userId = u.insertId;
    const names: [string, string][] = [
      ["xyz1", "XYZ PVT LTD"], ["xyz2", "XYZ PRIVATE LIMITED"], ["xyz3", "M/s. XYZ Pvt. Ltd."],
      ["sushRealty", "SUSHANKU REALTY PRIVATE LIMITED"], ["sushBuilders", "SUSHANKU BUILDERS LTD"],
      ["firm", "SAI DEVELOPERS"], ["llp", "ARVIAN REALTY LLP"], ["chs", "Indu Smruti CHS Ltd"],
      ["montage", "MONTAGE HOMES PVT LTD"], ["montage2", "Montage Homes (Thane) Private Limited"],
      ["manual1", "Manual Group One Pvt Ltd"], ["manual2", "MANUAL GROUP ONE PRIVATE LIMITED"],
    ];
    const [[src]] = await pool.query<RowDataPacket[]>("SELECT id FROM sources WHERE code = 'askrera_maharera_projects'");
    for (const [k, n] of names) {
      const [r] = await pool.query<import("@/lib/pg-compat").ResultSetHeader>(
        "INSERT INTO developers (legal_name, normalized_name, slug) VALUES (?, ?, ?)",
        [n, `${n.toUpperCase().replace(/[^A-Z0-9]/g, "")}${k}`, k],
      );
      dev[k] = r.insertId;
    }
    let i = 0;
    for (const [k, regDate] of [["xyz1", "2020-01-10"], ["xyz2", "2021-05-01"], ["sushRealty", "2023-06-01"], ["sushBuilders", "2019-01-01"], ["llp", "2024-02-01"], ["firm", "2018-01-01"]] as const) {
      await pool.query(
        `INSERT INTO rera_registrations (rera_id, registered_name, developer_id, status, registration_date, source_id, snapshot_as_of)
         VALUES (?, ?, ?, 'ongoing', ?, ?, '2026-11-14')`,
        [`P518000${String(46270 + i++).padStart(5, "0")}`, `Project ${k}`, dev[k], regDate, src.id],
      );
    }
    // A hand-made group that the resolver must not touch.
    const [g] = await pool.query<import("@/lib/pg-compat").ResultSetHeader>("INSERT INTO developer_groups (name, slug) VALUES ('Hand group', 'hand-group')");
    await pool.query("UPDATE developers SET group_id = ?, group_match_method = 'manual' WHERE id IN (?)", [g.insertId, [dev.manual1, dev.manual2]]);
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
  });

  it("groups spelling variants, fills promoter_projects and promoter_type, keeps manual groups", async () => {
    const r = await runResolution(pool);
    expect(r.developers).toBe(12);
    // xyz×3 → 1; manual1+2 → 1; everyone else distinct.
    expect(r.uniquePromoters).toBe(9);
    expect(r.promoterProjectsInserted).toBe(6);
    expect(r.manualGroupMembersKept).toBe(2);

    const xyz = await one("SELECT d.group_id, d.group_match_method, d.group_match_confidence, g.linking_evidence_json ev FROM developers d JOIN developer_groups g ON g.id = d.group_id WHERE d.id = ?", [dev.xyz3]);
    expect(xyz.group_match_method).toBe("rule");
    expect(Number(xyz.group_match_confidence)).toBe(0.95);
    const ev = JSON.parse(xyz.ev);
    expect(ev.kind).toBe("legal_entity");
    expect(ev.evidence[0]).toMatchObject({ type: "exact_normalised_name", value: "XYZPRIVATELIMITED" });
    expect(ev.evidence[0].developer_ids.sort()).toEqual([dev.xyz1, dev.xyz2, dev.xyz3].sort());
    const [[cnt]] = await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM developers WHERE group_id = ?", [xyz.group_id]);
    expect(Number(cnt.n)).toBe(3);

    const manual = await one("SELECT g.slug, d.group_match_method FROM developers d JOIN developer_groups g ON g.id = d.group_id WHERE d.id = ?", [dev.manual1]);
    expect(manual).toMatchObject({ slug: "hand-group", group_match_method: "manual" });

    const types = Object.fromEntries((await pool.query<RowDataPacket[]>("SELECT id, promoter_type, registry_status FROM developers"))[0].map((d) => [d.id, d]));
    expect(types[dev.xyz1].promoter_type).toBe("company");
    expect(types[dev.llp].promoter_type).toBe("llp");
    expect(types[dev.chs]).toMatchObject({ promoter_type: "society", registry_status: "not_applicable" });
    expect(types[dev.firm].promoter_type).toBeNull();
    const prov = await one("SELECT source_ref, extraction_method FROM field_provenance WHERE entity_type = 'developer' AND entity_id = ? AND field_name = 'promoter_type'", [String(dev.llp)]);
    expect(prov.extraction_method).toBe("import");

    // Idempotent.
    const again = await runResolution(pool);
    expect(again.groupsCreated).toBe(0);
    expect(again.groupsRemoved).toBe(0);
    expect(again.promoterProjectsInserted).toBe(0);
    expect(again.promoterTypeSetThisRun).toBe(0);
  });

  it("saves corporate fields with provenance, history, audit and risk flags", async () => {
    const res = await saveCorporateFields(pool, dev.sushRealty, { cin_or_llpin: "U70100MH2023PTC123456", incorporation_date: "2023-01-15", company_status: "Active", paid_up_capital: 100000 }, meta());
    expect(res.changed.sort()).toEqual(["cin_or_llpin", "company_status", "incorporation_date", "paid_up_capital"]);
    expect(res.riskFlags).toEqual(["recent_spv"]); // incorporated 2023-01-15, first registration 2023-06-01
    const d = await one("SELECT cin_or_llpin, registry_status, risk_flags FROM developers WHERE id = ?", [dev.sushRealty]);
    expect(d).toMatchObject({ cin_or_llpin: "U70100MH2023PTC123456", registry_status: "done", risk_flags: "recent_spv" });
    const p = await one("SELECT extraction_method, confidence, confidence_score, source_ref, verified_by FROM field_provenance WHERE entity_type='developer' AND entity_id = ? AND field_name = 'cin_or_llpin' AND is_current = 1", [String(dev.sushRealty)]);
    expect(p).toMatchObject({ extraction_method: "manual", confidence: "verified", source_ref: meta().sourceNote, verified_by: userId });
    expect(Number(p.confidence_score)).toBe(0.95);
    const h = await one("SELECT old_value, new_value FROM record_history WHERE entity='developer' AND entity_id = ? AND field = 'company_status'", [String(dev.sushRealty)]);
    expect(h).toMatchObject({ old_value: null, new_value: "Active" });
    const a = await one("SELECT action, actor_id FROM audit_log WHERE entity_type='developer' AND entity_id = ? ORDER BY id DESC LIMIT 1", [String(dev.sushRealty)]);
    expect(a).toMatchObject({ action: "promoter.update_registry", actor_id: userId });

    // Unchanged save writes nothing new.
    const before = await one("SELECT COUNT(*) n FROM record_history");
    const same = await saveCorporateFields(pool, dev.sushRealty, { company_status: "Active" }, meta());
    expect(same.changed).toEqual([]);
    expect((await one("SELECT COUNT(*) n FROM record_history")).n).toBe(before.n);

    // Status change → history keeps the old value; risk flags update.
    const struck = await saveCorporateFields(pool, dev.sushRealty, { company_status: "Strike Off" }, meta());
    expect(struck.riskFlags).toEqual(["status_not_active", "strike_off", "recent_spv"]);
    const h2 = await one("SELECT old_value, new_value FROM record_history WHERE entity='developer' AND entity_id = ? AND field = 'company_status' ORDER BY id DESC LIMIT 1", [String(dev.sushRealty)]);
    expect(h2).toMatchObject({ old_value: "Active", new_value: "Strike Off" });
    await saveCorporateFields(pool, dev.sushRealty, { company_status: "Active" }, meta());
  });

  it("forms a builder group from a shared director DIN (Sushanku example)", async () => {
    await upsertDirector(pool, dev.sushRealty, { din: "01234567", name: "Akshat Ashok Gupta", designation: "Director", appointedOn: null, ceasedOn: null }, meta());
    await upsertDirector(pool, dev.sushRealty, { din: "07654321", name: "Ankush Ashok Gupta", designation: "Director", appointedOn: null, ceasedOn: null }, meta());
    await upsertDirector(pool, dev.sushBuilders, { din: "07654321", name: "Ankush Ashok Gupta", designation: "Managing Director", appointedOn: "2010-01-01", ceasedOn: null }, meta());
    const r = await runResolution(pool);
    expect(r.groupsByEvidence.shared_director).toBe(1);
    const rows = (await pool.query<RowDataPacket[]>(
      "SELECT d.id, d.group_id, g.name, g.linking_evidence_json ev FROM developers d JOIN developer_groups g ON g.id = d.group_id WHERE d.id IN (?)",
      [[dev.sushRealty, dev.sushBuilders]],
    ))[0];
    expect(rows).toHaveLength(2);
    expect(rows[0].group_id).toBe(rows[1].group_id);
    const ev = JSON.parse(rows[0].ev);
    expect(ev.kind).toBe("builder_group");
    expect(ev.evidence.map((e: { type: string }) => e.type)).toEqual(["shared_director:07654321"]);
    expect(rows[0].name).toMatch(/group$/);

    // Ceasing the shared directorship removes the evidence → the resolver ungroups and deletes its empty group.
    await upsertDirector(pool, dev.sushBuilders, { din: "07654321", name: "Ankush Ashok Gupta", designation: "Managing Director", appointedOn: "2010-01-01", ceasedOn: "2024-01-01" }, meta());
    const r2 = await runResolution(pool);
    expect(r2.groupsRemoved).toBe(1);
    expect((await one("SELECT group_id FROM developers WHERE id = ?", [dev.sushBuilders])).group_id).toBeNull();
    await removeDirector(pool, dev.sushBuilders, "07654321", meta());
    expect((await one("SELECT COUNT(*) n FROM directors WHERE din = '07654321'")).n).toBe(1); // still linked to Realty
  });

  it("keeps a duplicate CIN as an identifier claim and links it as shared_cin", async () => {
    await saveCorporateFields(pool, dev.montage, { cin_or_llpin: "U45200MH2010PTC654321" }, meta());
    const res = await saveCorporateFields(pool, dev.montage2, { cin_or_llpin: "u45200mh2010ptc654321" }, meta());
    expect(res.warnings[0]).toMatch(/already recorded on promoter/);
    expect((await one("SELECT cin_or_llpin FROM developers WHERE id = ?", [dev.montage2])).cin_or_llpin).toBeNull();
    await runResolution(pool);
    const a = await one("SELECT group_id FROM developers WHERE id = ?", [dev.montage]);
    const b = await one("SELECT group_id, g.linking_evidence_json ev FROM developers d JOIN developer_groups g ON g.id = d.group_id WHERE d.id = ?", [dev.montage2]);
    expect(a.group_id).toBe(b.group_id);
    expect(JSON.parse(b.ev).evidence[0].type).toBe("shared_cin");
    const pe = (await pool.query<RowDataPacket[]>("SELECT entity_key FROM promoter_entities WHERE developer_id IN (?)", [[dev.montage, dev.montage2]]))[0];
    expect(new Set(pe.map((x) => x.entity_key))).toEqual(new Set(["cin:U45200MH2010PTC654321"]));
  });

  it("flags many open charges; manual and blocked providers behave", async () => {
    for (let n = 0; n < 6; n++) {
      await addCharge(pool, dev.llp, { chargeId: `C${n}`, lender: "HDFC Bank Limited", amount: 1_00_00_000, createdOn: "2025-10-17", status: "open" }, meta());
    }
    const d = await one("SELECT risk_flags FROM developers WHERE id = ?", [dev.llp]);
    expect(d.risk_flags).toBe("many_open_charges");
    // Re-adding the same charge ID updates instead of duplicating.
    await addCharge(pool, dev.llp, { chargeId: "C0", lender: "HDFC Bank Limited", amount: 1_00_00_000, createdOn: "2025-10-17", status: "satisfied" }, meta());
    expect((await one("SELECT COUNT(*) n FROM promoter_charges WHERE developer_id = ?", [dev.llp])).n).toBe(6);
    expect((await one("SELECT risk_flags FROM developers WHERE id = ?", [dev.llp])).risk_flags).toBeNull();

    const manual = await createManualProvider({ record: { cinOrLlpin: "AAB-1234", companyStatus: "Active" }, sourceNote: "LLP master data PDF 2026-11-17", confidence: 0.9 })
      .lookup({ developerId: dev.llp, legalName: "ARVIAN REALTY LLP" });
    const applied = await applyRegistryResult(pool, dev.llp, manual, userId);
    expect(applied.changed.sort()).toEqual(["cin_or_llpin", "company_status"]);

    const blocked = await createLicensedProvider({}).lookup({ developerId: dev.firm, legalName: "SAI DEVELOPERS" });
    expect(blocked.status).toBe("blocked_auth");
    const before = await one("SELECT registry_status FROM developers WHERE id = ?", [dev.firm]);
    await applyRegistryResult(pool, dev.firm, blocked, null);
    expect((await one("SELECT registry_status FROM developers WHERE id = ?", [dev.firm])).registry_status).toBe(before.registry_status);
  });
});
