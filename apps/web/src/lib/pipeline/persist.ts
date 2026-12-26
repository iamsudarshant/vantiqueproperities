/**
 * Generic persistence of a validated hand-off. Every value goes through ./provenance `writeField`
 * (MahaRERA wins, verified values protected, history before overwrite).
 *
 *   records.project / rera_project_details  → rera_project_details columns (entity 'rera_project_details');
 *                                             registry-only columns → rera_registrations (entity 'rera_registration')
 *   records.promoter / developers           → developers registry columns (entity 'developer'; promoter tasks only)
 *   records.building / unit_type / parking / professional / agent / location_context
 *                                           → the rera_* child table, replaced as a whole row set per project
 *                                             (entity = table name, field 'rows'; location_context per source)
 *   conflicts[]                             → conflict_log as reported by the agent
 * Other tables (litigation, documents, assets, qpr…) are not written generically: the adapter supplies `persist`.
 * Unknown columns are dropped and listed; nothing is guessed.
 */
import type { PoolConnection, RowDataPacket } from "@/lib/pg-compat";
import type { AgentTask } from "./agent";
import { recordFields, type HandOff, type PipelineRecord, type Provenance } from "./contract";
import { writeField, type FieldTarget, type WriteAction } from "./provenance";

const TABLE_ALIAS: Record<string, string> = {
  project: "rera_project_details", rera_project_details: "rera_project_details", rera_registrations: "rera_registrations",
  promoter: "developers", developers: "developers",
  building: "rera_buildings", rera_buildings: "rera_buildings",
  unit_type: "rera_unit_types", rera_unit_types: "rera_unit_types",
  parking: "rera_parking", rera_parking: "rera_parking",
  professional: "rera_professionals", rera_professionals: "rera_professionals",
  agent: "rera_agents", rera_agents: "rera_agents",
  location_context: "location_context",
};
const ROW_TABLES = new Set(["rera_buildings", "rera_unit_types", "rera_parking", "rera_professionals", "rera_agents", "location_context"]);

/** Spec field names → our columns (first existing column wins). */
const PROJECT_FIELD_ALIAS: Record<string, string[]> = {
  project_name: ["registered_name"],
  proposed_completion_original: ["original_completion"],
  proposed_completion_revised: ["revised_completion", "proposed_completion"],
};
/** Where an existing registry value lives for a rera_project_details column (MahaRERA-wins baseline). */
const DETAILS_BASELINE: Record<string, string> = { original_completion: "original_completion", revised_completion: "proposed_completion" };
/** rera_registrations columns the pipeline may write (with provenance); everything else there is importer-owned. */
const REGISTRY_WRITABLE = new Set(["registered_name", "status", "project_type", "registration_date", "original_completion", "proposed_completion", "total_units", "pincode", "promoter_name_raw"]);
const DEVELOPER_WRITABLE = new Set([
  "promoter_type", "cin_or_llpin", "pan_masked", "incorporation_date", "roc", "authorised_capital", "paid_up_capital",
  "company_status", "last_agm_date", "registered_address", "website", "risk_flags", "registry_status",
]);
const KEY_FIELDS = new Set(["rera_no", "rera_id", "id", "promoter_id", "updated_at", "created_at", "computed_at"]);

type Columns = Set<string>;
const columnCache = new Map<string, Columns>();

async function columns(conn: PoolConnection, table: string): Promise<Columns> {
  const hit = columnCache.get(table);
  if (hit) return hit;
  const [rows] = await conn.query<RowDataPacket[]>(
    // Identity (auto-increment) and generated columns are never written.
    `SELECT column_name AS c, CASE WHEN is_identity = 'YES' OR is_generated <> 'NEVER' THEN 'generated' ELSE '' END AS e
       FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ?`,
    [table],
  );
  const set = new Set(rows.filter((r) => !/GENERATED|VIRTUAL|STORED|auto_increment/i.test(String(r.e ?? ""))).map((r) => String(r.c)));
  columnCache.set(table, set);
  return set;
}

export function resetColumnCache() {
  columnCache.clear();
}

export type PersistSummary = {
  writes: Partial<Record<WriteAction, number>>;
  tables: string[];
  unsupported: string[];
  dropped: string[];
  errors: string[];
  agentConflicts: number;
};

function bump(s: PersistSummary, a: WriteAction) {
  s.writes[a] = (s.writes[a] ?? 0) + 1;
}

async function persistProject(conn: PoolConnection, rec: PipelineRecord, task: AgentTask, s: PersistSummary) {
  const details = await columns(conn, "rera_project_details");
  const registry = await columns(conn, "rera_registrations");
  const prov = rec._provenance as Provenance;
  for (const [rawField, value] of Object.entries(recordFields(rec))) {
    if (KEY_FIELDS.has(rawField)) continue;
    const candidates = PROJECT_FIELD_ALIAS[rawField] ?? [rawField];
    const col = candidates.find((c) => details.has(c) || (REGISTRY_WRITABLE.has(c) && registry.has(c)));
    if (!col) {
      s.dropped.push(`project.${rawField}`);
      continue;
    }
    let entityType: string;
    let target: FieldTarget;
    if (details.has(col)) {
      entityType = "rera_project_details";
      const base = DETAILS_BASELINE[col];
      target = {
        table: "rera_project_details", keyColumn: "rera_id", keyValue: task.entityId, column: col,
        baseline: base && registry.has(base) ? { table: "rera_registrations", keyColumn: "rera_id", keyValue: task.entityId, column: base } : null,
      };
    } else {
      entityType = "rera_registration";
      target = { table: "rera_registrations", keyColumn: "rera_id", keyValue: task.entityId, column: col };
    }
    try {
      const r = await writeField(conn, { entityType, entityId: task.entityId, field: col, value, source: task.source, provenance: prov, target });
      bump(s, r.action);
    } catch (e) {
      s.errors.push(`project.${col}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

async function persistPromoter(conn: PoolConnection, rec: PipelineRecord, task: AgentTask, s: PersistSummary) {
  const cols = await columns(conn, "developers");
  const prov = rec._provenance as Provenance;
  for (const [field, value] of Object.entries(recordFields(rec))) {
    if (KEY_FIELDS.has(field)) continue;
    if (!DEVELOPER_WRITABLE.has(field) || !cols.has(field)) {
      s.dropped.push(`promoter.${field}`);
      continue;
    }
    try {
      const r = await writeField(conn, {
        entityType: "developer", entityId: task.entityId, field, value, source: task.source, provenance: prov,
        target: { table: "developers", keyColumn: "id", keyValue: Number(task.entityId), column: field },
      });
      bump(s, r.action);
    } catch (e) {
      s.errors.push(`promoter.${field}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

async function persistRows(conn: PoolConnection, table: string, recs: PipelineRecord[], task: AgentTask, s: PersistSummary) {
  const cols = await columns(conn, table);
  const hasSource = cols.has("source");
  const rows = recs.map((rec) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(recordFields(rec))) {
      if (KEY_FIELDS.has(k)) continue;
      if (!cols.has(k)) {
        s.dropped.push(`${table}.${k}`);
        continue;
      }
      out[k] = typeof v === "boolean" ? (v ? 1 : 0) : v;
    }
    if (hasSource && out.source == null) out.source = task.source;
    return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
  });
  // The least confident record's provenance stands for the set (conservative).
  const prov = recs.map((r) => r._provenance as Provenance).sort((a, b) => a.confidence - b.confidence)[0];
  const field = hasSource ? `rows.${task.source}` : "rows";
  const apply = async (c: PoolConnection, value: unknown) => {
    const list = value as Record<string, unknown>[];
    await c.query(`DELETE FROM \`${table}\` WHERE rera_id = ?${hasSource ? " AND source = ?" : ""}`, hasSource ? [task.entityId, task.source] : [task.entityId]);
    for (const r of list) {
      const keys = ["rera_id", ...Object.keys(r)];
      await c.query(
        `INSERT INTO \`${table}\` (${keys.map((k) => `\`${k}\``).join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`,
        [task.entityId, ...Object.values(r).map((v) => (v !== null && typeof v === "object" ? JSON.stringify(v) : v))],
      );
    }
  };
  try {
    const r = await writeField(conn, { entityType: table, entityId: task.entityId, field, value: rows, source: task.source, provenance: prov, apply });
    bump(s, r.action);
  } catch (e) {
    s.errors.push(`${table}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Write a hand-off's records and conflicts. Runs inside the caller's transaction. */
export async function persistHandOff(conn: PoolConnection, h: HandOff, task: AgentTask): Promise<PersistSummary> {
  const s: PersistSummary = { writes: {}, tables: [], unsupported: [], dropped: [], errors: [], agentConflicts: 0 };
  for (const [specTable, recs] of Object.entries(h.records)) {
    if (!recs.length) continue;
    const table = TABLE_ALIAS[specTable];
    const fits =
      table &&
      ((task.entityType === "rera" && table !== "developers") || (task.entityType === "promoter" && table === "developers"));
    if (!fits) {
      s.unsupported.push(specTable);
      continue;
    }
    s.tables.push(table);
    if (table === "rera_project_details" || table === "rera_registrations") for (const r of recs) await persistProject(conn, r, task, s);
    else if (table === "developers") for (const r of recs) await persistPromoter(conn, r, task, s);
    else if (ROW_TABLES.has(table)) await persistRows(conn, table, recs, task, s);
  }
  for (const c of h.conflicts) {
    await conn.query(
      `INSERT INTO conflict_log (entity, entity_id, field, value_a, source_a, value_b, source_b, resolution, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        c.entity, c.entity_id, c.field, c.value_a == null ? null : String(c.value_a), c.source_a, c.value_b == null ? null : String(c.value_b), c.source_b,
        c.resolution ?? null, c.resolution && c.resolution !== "manual" ? new Date().toISOString().slice(0, 19).replace("T", " ") : null,
      ],
    );
    s.agentConflicts++;
  }
  s.dropped = [...new Set(s.dropped)];
  return s;
}

/**
 * Parser fill rate of a hand-off: share of expected fields that are non-null. With `expectedFields`
 * missing fields count as empty; without it, the fields present in the records are the denominator.
 * Null for hand-offs without records.
 */
export function fillRate(h: HandOff, expected?: Readonly<Record<string, readonly string[]>>): number | null {
  let total = 0;
  let filled = 0;
  for (const [table, recs] of Object.entries(h.records)) {
    for (const rec of recs) {
      const f = recordFields(rec);
      const keys = expected?.[table] ?? Object.keys(f).filter((k) => !KEY_FIELDS.has(k));
      for (const k of keys) {
        total++;
        const v = f[k];
        if (v !== null && v !== undefined && v !== "") filled++;
      }
    }
  }
  return total ? filled / total : null;
}
