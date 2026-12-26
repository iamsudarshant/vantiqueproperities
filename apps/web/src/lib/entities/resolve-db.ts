/**
 * Agent C (Entity Resolver): database run. Loads promoters, clusters them (cluster.ts) and writes:
 *   - promoter_projects (role 'promoter') from rera_registrations.developer_id
 *   - promoter_entities (legal-entity cluster per developer row)
 *   - developer_groups + resolver_groups + developers.group_id for every cluster with ≥ 2 rows,
 *     with linking_evidence_json
 *   - developers.promoter_type (only where NULL) and registry_status 'not_applicable' for non-corporate types,
 *     each with field_provenance
 * Never deletes or merges developers rows. Manual groups (group_match_method='manual', or groups not created
 * by the resolver) are left alone. Idempotent: re-running with the same data changes nothing.
 *
 * Takes a mysql2 Pool so it can run from a script, a test or a pipeline adapter.
 */
import type { Pool, PoolConnection, RowDataPacket } from "@/lib/pg-compat";
import { displayName } from "../format";
import { slugify } from "../importer/maharera";
import { evidenceJson, resolveEntities, type ClusterOptions, type PromoterInput } from "./cluster";
import { inferPromoterType, registryApplicable, type PromoterType } from "./normalise";

export type ResolutionReport = {
  runId: number;
  dryRun: boolean;
  developers: number;
  registrations: number;
  uniquePromoters: number;
  groups: { total: number; legal_entity: number; builder_group: number; developersInGroups: number };
  groupsByEvidence: Record<string, number>;
  edgesByEvidence: Record<string, number>;
  skipped: Record<string, number>;
  promoterTypeCounts: Record<string, number>;
  promoterTypeSetThisRun: number;
  registryNotApplicableSet: number;
  promoterProjectsInserted: number;
  promoterProjectsStale: number;
  groupsCreated: number;
  groupsUpdated: number;
  groupsRemoved: number;
  manualGroupMembersKept: number;
  largestGroups: { name: string; members: number; kind: string; evidence: string[] }[];
};

const chunk = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

async function inTx<T>(pool: Pool, fn: (c: PoolConnection) => Promise<T>): Promise<T> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const r = await fn(conn);
    await conn.commit();
    return r;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
}

type DevRow = {
  id: number; legal_name: string; cin_or_llpin: string | null; pan_masked: string | null; registered_address: string | null;
  group_id: number | null; group_match_method: string | null; promoter_type: PromoterType | null; registry_status: string; projects: number;
};

export async function loadPromoterInputs(pool: Pool) {
  const [devs] = await pool.query<RowDataPacket[]>(
    `SELECT d.id, d.legal_name, d.cin_or_llpin, d.pan_masked, d.registered_address, d.group_id, d.group_match_method,
            d.promoter_type, d.registry_status, COUNT(r.rera_id) projects
       FROM developers d LEFT JOIN rera_registrations r ON r.developer_id = d.id
      GROUP BY d.id ORDER BY d.id`,
  );
  const [ids] = await pool.query<RowDataPacket[]>("SELECT developer_id, kind, value FROM promoter_identifiers");
  const [dirs] = await pool.query<RowDataPacket[]>("SELECT developer_id, din FROM promoter_directors WHERE ceased_on IS NULL");
  const idsBy = new Map<number, { kind: "cin" | "llpin" | "pan"; value: string }[]>();
  for (const r of ids) {
    const k = Number(r.developer_id);
    if (!idsBy.has(k)) idsBy.set(k, []);
    idsBy.get(k)!.push({ kind: r.kind, value: r.value });
  }
  const dirsBy = new Map<number, string[]>();
  for (const r of dirs) {
    const k = Number(r.developer_id);
    if (!dirsBy.has(k)) dirsBy.set(k, []);
    dirsBy.get(k)!.push(String(r.din));
  }
  const rows: DevRow[] = devs.map((d) => ({ ...(d as DevRow), id: Number(d.id), group_id: d.group_id == null ? null : Number(d.group_id), projects: Number(d.projects) }));
  const inputs: PromoterInput[] = rows.map((d) => ({
    id: d.id, legalName: d.legal_name, cinOrLlpin: d.cin_or_llpin, pan: d.pan_masked, registeredAddress: d.registered_address,
    identifiers: idsBy.get(d.id) ?? [], directorDins: dirsBy.get(d.id) ?? [], projects: d.projects,
  }));
  return { rows, inputs };
}

export async function runResolution(pool: Pool, opts: ClusterOptions & { dryRun?: boolean; log?: (s: string) => void } = {}): Promise<ResolutionReport> {
  const log = opts.log ?? (() => {});
  const dryRun = !!opts.dryRun;
  const [run] = await pool.query<import("@/lib/pg-compat").ResultSetHeader>("INSERT INTO entity_resolution_runs (dry_run) VALUES (?)", [dryRun ? 1 : 0]);
  const runId = run.insertId;

  const { rows, inputs } = await loadPromoterInputs(pool);
  log(`loaded ${rows.length} developer rows`);
  const res = resolveEntities(inputs, opts);
  log(`legal entities ${res.stats.legalEntities}; groups ${res.stats.groups}`);

  const byId = new Map(rows.map((r) => [r.id, r]));
  const [[{ n: registrations }]] = await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM rera_registrations");

  // Promoter type for rows that have none yet (manual values are never overwritten).
  const typeUpdates = new Map<PromoterType, number[]>();
  for (const r of rows) {
    if (r.promoter_type) continue;
    const t = inferPromoterType(res.normalised.get(r.id)!.name);
    if (!t) continue;
    if (!typeUpdates.has(t)) typeUpdates.set(t, []);
    typeUpdates.get(t)!.push(r.id);
  }

  const report: ResolutionReport = {
    runId, dryRun, developers: rows.length, registrations: Number(registrations), uniquePromoters: res.stats.legalEntities,
    groups: { total: res.stats.groups, legal_entity: res.stats.groupsByKind.legal_entity, builder_group: res.stats.groupsByKind.builder_group, developersInGroups: res.stats.developersInGroups },
    groupsByEvidence: {}, edgesByEvidence: res.stats.edgesByEvidence, skipped: res.stats.skipped,
    promoterTypeCounts: {}, promoterTypeSetThisRun: [...typeUpdates.values()].reduce((a, b) => a + b.length, 0), registryNotApplicableSet: 0,
    promoterProjectsInserted: 0, promoterProjectsStale: 0, groupsCreated: 0, groupsUpdated: 0, groupsRemoved: 0, manualGroupMembersKept: 0,
    largestGroups: [],
  };
  for (const g of res.groups) {
    for (const fam of new Set(g.evidence.map((e) => (e.type.startsWith("shared_director:") ? "shared_director" : e.type)))) {
      report.groupsByEvidence[fam] = (report.groupsByEvidence[fam] ?? 0) + 1;
    }
  }
  report.largestGroups = [...res.groups]
    .sort((a, b) => b.memberIds.length - a.memberIds.length)
    .slice(0, 10)
    .map((g) => ({ name: g.name, members: g.memberIds.length, kind: g.kind, evidence: [...new Set(g.evidence.map((e) => e.type))] }));

  if (!dryRun) {
    await inTx(pool, async (conn) => {
      // 1. promoter_projects from the registry's promoter link.
      const [ins] = await conn.query<import("@/lib/pg-compat").ResultSetHeader>(
        `INSERT IGNORE INTO promoter_projects (developer_id, rera_id, role)
         SELECT developer_id, rera_id, 'promoter' FROM rera_registrations WHERE developer_id IS NOT NULL`,
      );
      report.promoterProjectsInserted = ins.affectedRows;
      const [[stale]] = await conn.query<RowDataPacket[]>(
        `SELECT COUNT(*) n FROM promoter_projects pp JOIN rera_registrations r ON r.rera_id = pp.rera_id
          WHERE pp.role = 'promoter' AND (r.developer_id IS NULL OR r.developer_id <> pp.developer_id)`,
      );
      report.promoterProjectsStale = Number(stale.n);

      // 2. Legal-entity clusters.
      await conn.query("DELETE FROM promoter_entities");
      const entityName = new Map<string, string>();
      for (const e of res.entities) entityName.set(e.key, e.canonicalName);
      for (const part of chunk(rows, 1000)) {
        await conn.query("INSERT INTO promoter_entities (developer_id, entity_key, canonical_name, normalised_name, run_id) VALUES ?", [
          part.map((r) => {
            const key = res.entityKeyOf(r.id);
            return [r.id, key.slice(0, 320), (entityName.get(key) ?? "").slice(0, 300), res.normalised.get(r.id)!.name.slice(0, 300), runId];
          }),
        ]);
      }

      // 3. Groups.
      await applyGroups(conn, res.groups, byId, runId, report);

      // 4. Promoter type + registry applicability, with provenance.
      const [[src]] = await conn.query<RowDataPacket[]>("SELECT id FROM sources WHERE code = 'entity_resolver'");
      for (const [type, ids] of typeUpdates) {
        for (const part of chunk(ids, 1000)) {
          await conn.query("UPDATE developers SET promoter_type = ? WHERE id IN (?) AND promoter_type IS NULL", [type, part]);
          if (registryApplicable(type) === false) {
            const [u] = await conn.query<import("@/lib/pg-compat").ResultSetHeader>(
              "UPDATE developers SET registry_status = 'not_applicable' WHERE id IN (?) AND registry_status = 'pending'", [part],
            );
            report.registryNotApplicableSet += u.affectedRows;
          }
          await conn.query(
            `INSERT INTO field_provenance (entity_type, entity_id, field_name, value_json, source_id, source_name, source_ref, retrieved_at, confidence, confidence_score, extraction_method)
             VALUES ?`,
            [part.map((id) => ["developer", String(id), "promoter_type", JSON.stringify(type), src.id, "Entity resolver", `rule:name_suffix (${byId.get(id)!.legal_name})`.slice(0, 1000), new Date(), "indicative", 0.8, "import"])],
          );
        }
      }
    });
  }

  const [types] = await pool.query<RowDataPacket[]>("SELECT COALESCE(promoter_type, 'unknown') t, COUNT(*) n FROM developers GROUP BY t ORDER BY n DESC");
  for (const t of types) report.promoterTypeCounts[t.t] = Number(t.n);
  if (dryRun) {
    // Show what the counts would be.
    for (const [t, ids] of typeUpdates) {
      report.promoterTypeCounts[t] = (report.promoterTypeCounts[t] ?? 0) + ids.length;
      report.promoterTypeCounts.unknown = (report.promoterTypeCounts.unknown ?? 0) - ids.length;
    }
  }
  await pool.query("UPDATE entity_resolution_runs SET finished_at = UTC_TIMESTAMP(), stats_json = ? WHERE id = ?", [JSON.stringify(report), runId]);
  return report;
}

async function applyGroups(conn: PoolConnection, groups: ReturnType<typeof resolveEntities>["groups"], byId: Map<number, DevRow>, runId: number, report: ResolutionReport) {
  const [rg] = await conn.query<RowDataPacket[]>("SELECT group_id FROM resolver_groups");
  const resolverGroups = new Set(rg.map((r) => Number(r.group_id)));
  const [slugRows] = await conn.query<RowDataPacket[]>("SELECT slug FROM developer_groups");
  const slugs = new Set(slugRows.map((r) => String(r.slug)));
  const uniqueSlug = (name: string) => {
    const base = `group-${slugify(name, 150) || "promoter"}`;
    let s = base;
    for (let i = 2; slugs.has(s); i++) s = `${base}-${i}`;
    slugs.add(s);
    return s;
  };
  // A row is under manual control if an editor grouped it, or it sits in a group the resolver did not create.
  const manual = (id: number) => {
    const d = byId.get(id)!;
    return d.group_match_method === "manual" || (d.group_id != null && !resolverGroups.has(d.group_id));
  };

  const used = new Set<number>();
  const assigned = new Set<number>();
  for (const g of groups) {
    const members = g.memberIds.filter((id) => !manual(id));
    report.manualGroupMembersKept += g.memberIds.length - members.length;
    if (members.length < 2) continue;
    const existing = [...new Set(members.map((id) => byId.get(id)!.group_id).filter((x): x is number => x != null && resolverGroups.has(x) && !used.has(x)))].sort((a, b) => a - b);
    const name = (g.kind === "builder_group" ? `${displayName(g.name)} group` : displayName(g.name)).slice(0, 200);
    const evidence = JSON.stringify(evidenceJson(g, runId));
    let groupId: number;
    if (existing.length) {
      groupId = existing[0];
      await conn.query("UPDATE developer_groups SET name = ?, linking_evidence_json = ? WHERE id = ?", [name, evidence, groupId]);
      await conn.query("UPDATE resolver_groups SET kind = ?, run_id = ? WHERE group_id = ?", [g.kind, runId, groupId]);
      report.groupsUpdated++;
    } else {
      const [ins] = await conn.query<import("@/lib/pg-compat").ResultSetHeader>(
        "INSERT INTO developer_groups (name, slug, confidence, linking_evidence_json) VALUES (?, ?, 'indicative', ?)",
        [name, uniqueSlug(name), evidence],
      );
      groupId = ins.insertId;
      await conn.query("INSERT INTO resolver_groups (group_id, kind, run_id) VALUES (?, ?, ?)", [groupId, g.kind, runId]);
      resolverGroups.add(groupId);
      report.groupsCreated++;
    }
    used.add(groupId);
    await conn.query(
      "UPDATE developers SET group_id = ?, group_match_method = 'rule', group_match_confidence = ? WHERE id IN (?) AND (group_match_method IS NULL OR group_match_method = 'rule')",
      [groupId, g.confidence, members],
    );
    members.forEach((m) => assigned.add(m));
  }

  // Rows the resolver grouped before but no longer can (evidence removed): ungroup them.
  const orphaned = [...byId.values()].filter((d) => d.group_id != null && resolverGroups.has(d.group_id) && !assigned.has(d.id) && d.group_match_method !== "manual").map((d) => d.id);
  for (const part of chunk(orphaned, 1000)) {
    await conn.query("UPDATE developers SET group_id = NULL, group_match_method = NULL, group_match_confidence = NULL WHERE id IN (?)", [part]);
  }
  // Remove empty resolver groups unless something else points at them.
  const unused = [...resolverGroups].filter((id) => !used.has(id));
  for (const part of chunk(unused, 1000)) {
    const [del] = await conn.query<import("@/lib/pg-compat").ResultSetHeader>(
      `DELETE FROM developer_groups g
        WHERE g.id IN (?)
          AND NOT EXISTS (SELECT 1 FROM developers d WHERE d.group_id = g.id)
          AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.developer_group_id = g.id)
          AND NOT EXISTS (SELECT 1 FROM developer_sites s WHERE s.group_id = g.id)`,
      [part],
    );
    report.groupsRemoved += del.affectedRows;
  }
}
