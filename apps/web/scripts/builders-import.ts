/**
 * Builders section import (owner approved 2026-11-22). Reads data/builders/builders.json — builders found on their own
 * websites and the MahaRERA projects each site lists — into `builders` and `builder_projects` (migration 031).
 *
 *   npm run builders:import              dry run (default): prints what would change
 *   npm run builders:import -- --apply   write
 *
 * Idempotent: builders are matched by website host; each imported builder's project list is replaced by the file's.
 * Builders missing from the file are left alone. Every apply is audit-logged.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { createPool, type ResultSetHeader, type RowDataPacket } from "../src/lib/pg-compat";
import { slugify } from "../src/lib/importer/maharera";

type Link = { rera: string; projectId: number; siteStatus: "ongoing" | "completed" | "upcoming" | null; relation: "own_promoter" | "name_match" | "different_promoter"; evidence: string };
type FileBuilder = { host: string; website: string; name: string; groupId: number | null; links: Link[] };
type FileShape = { checkedAt: string; builders: FileBuilder[] };

const FILE = path.resolve(__dirname, "../../../data/builders/builders.json");
const RELATION_RANK = { own_promoter: 0, name_match: 1, different_promoter: 2 } as const;

/** One row per project: a site can list several registrations (phases) of the same project. */
export function projectRows(links: Link[]) {
  const by = new Map<number, { reraIds: string[]; statuses: Set<string>; relation: Link["relation"]; evidence: string }>();
  for (const l of links) {
    const e = by.get(l.projectId) ?? { reraIds: [], statuses: new Set<string>(), relation: l.relation, evidence: l.evidence };
    if (!e.reraIds.includes(l.rera)) e.reraIds.push(l.rera);
    if (l.siteStatus) e.statuses.add(l.siteStatus);
    if (RELATION_RANK[l.relation] < RELATION_RANK[e.relation]) e.relation = l.relation;
    by.set(l.projectId, e);
  }
  return [...by].map(([projectId, e]) => ({
    projectId,
    reraIds: e.reraIds.sort().join(", ").slice(0, 500),
    // a project with any phase still being built is ongoing
    siteStatus: e.statuses.has("ongoing") ? "ongoing" : e.statuses.has("upcoming") ? "upcoming" : e.statuses.has("completed") ? "completed" : null,
    relation: e.relation,
    evidence: e.evidence.slice(0, 1000),
  }));
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const apply = process.argv.includes("--apply");
  const data = JSON.parse(readFileSync(FILE, "utf8")) as FileShape;
  const pool = createPool(url, { connectionLimit: 2, statementTimeoutMs: 0 });
  try {
    const [[mig]] = await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = 'builder_projects'");
    if (!Number(mig.n)) throw new Error("Table builder_projects missing: run npm run db:migrate first.");
    const [projRows] = await pool.query<RowDataPacket[]>("SELECT id FROM projects");
    const projectIds = new Set(projRows.map((r) => Number(r.id)));
    const [groupRows] = await pool.query<RowDataPacket[]>("SELECT id FROM developer_groups");
    const groupIds = new Set(groupRows.map((r) => Number(r.id)));
    const [existing] = await pool.query<RowDataPacket[]>("SELECT id, host, slug FROM builders");
    const byHost = new Map(existing.map((r) => [String(r.host), { id: Number(r.id), slug: String(r.slug) }]));
    const slugs = new Set(existing.map((r) => String(r.slug)));

    const plan = data.builders.map((b) => {
      const rows = projectRows(b.links.filter((l) => projectIds.has(l.projectId)));
      const prior = byHost.get(b.host);
      let slug = prior?.slug;
      if (!slug) {
        const base = slugify(b.name) || slugify(b.host.split(".")[0]);
        slug = slugs.has(base) ? `${base}-${slugify(b.host.split(".")[0])}` : base;
        for (let n = 2; slugs.has(slug); n++) slug = `${base}-${n}`;
        slugs.add(slug);
      }
      return { ...b, slug, rows, priorId: prior?.id ?? null, groupId: b.groupId && groupIds.has(b.groupId) ? b.groupId : null };
    }).filter((b) => b.rows.length);

    const links = plan.reduce((n, b) => n + b.rows.length, 0);
    const perProject = new Map<number, number>();
    for (const b of plan) for (const r of b.rows) perProject.set(r.projectId, (perProject.get(r.projectId) ?? 0) + 1);
    const shared = [...perProject.values()].filter((n) => n > 1).length;
    const rel = { own_promoter: 0, name_match: 0, different_promoter: 0 };
    for (const b of plan) for (const r of b.rows) rel[r.relation]++;
    console.log(`${apply ? "Applying" : "Dry run"}: ${plan.length} builders (${plan.filter((b) => !b.priorId).length} new), ${links} builder-project links, ` +
      `${shared} projects listed by 2+ builders. Relations: ${JSON.stringify(rel)}. Checked ${data.checkedAt}.`);
    if (!apply) {
      for (const b of plan.slice(0, 15)) console.log(`  ${b.name}  /builders/${b.slug}  ${b.rows.length} projects`);
      if (plan.length > 15) console.log(`  … ${plan.length - 15} more`);
      return;
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      for (const b of plan) {
        let id = b.priorId;
        if (id) {
          await conn.query("UPDATE builders SET name = ?, website = ?, developer_group_id = ?, checked_at = ? WHERE id = ?", [b.name, b.website, b.groupId, data.checkedAt, id]);
          await conn.query("DELETE FROM builder_projects WHERE builder_id = ?", [id]);
        } else {
          const [res] = await conn.query<ResultSetHeader>(
            "INSERT INTO builders (name, slug, website, host, developer_group_id, checked_at) VALUES (?, ?, ?, ?, ?, ?)",
            [b.name, b.slug, b.website, b.host, b.groupId, data.checkedAt],
          );
          id = res.insertId;
        }
        await conn.query(
          "INSERT INTO builder_projects (builder_id, project_id, rera_ids, site_status, relation, evidence_url, checked_at) VALUES ?",
          [b.rows.map((r) => [id, r.projectId, r.reraIds, r.siteStatus, r.relation, r.evidence, data.checkedAt])],
        );
      }
      await conn.query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (NULL, 'builders.import', 'builders', 'all', ?)", [
        JSON.stringify({ builders: plan.length, links, shared, relations: rel, checkedAt: data.checkedAt }),
      ]);
      await conn.commit();
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
    console.log("Done.");
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
