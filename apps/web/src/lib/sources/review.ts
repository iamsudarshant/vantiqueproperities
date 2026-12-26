import "server-only";
/**
 * Manual review queue: open conflicts (MahaRERA vs other sources) and location validation flags.
 * Litigation review lives in ./litigation (listPendingLitigation / reviewLitigation).
 */
import type { RowDataPacket } from "@/lib/pg-compat";
import { Where } from "../admin-filters";
import { query } from "../db";
import { cleanText } from "./csv";
import { audit, inTransaction } from "./store";

export const RESOLUTIONS = ["maharera_wins", "accepted_b", "dismissed"] as const;
export type Resolution = (typeof RESOLUTIONS)[number];

/** "location" = coordinate validation flags; "other" = every other open conflict. */
export type ConflictKind = "location" | "other";

const OPEN = "(c.resolution IS NULL OR c.resolution = 'manual')";
const KIND_SQL: Record<ConflictKind, string> = {
  location: "c.entity = 'project' AND c.field = 'location'",
  other: "NOT (c.entity = 'project' AND c.field = 'location')",
};

export type ConflictRow = {
  id: number; entity: string; entityId: string; field: string; valueA: string | null; sourceA: string; valueB: string | null; sourceB: string;
  resolution: string | null; createdAt: string; projectName: string | null; projectId: number | null;
};

/** Optional table filters for open conflicts (absent = previous behaviour). */
export type ConflictFilter = { q?: string; source?: string | null; from?: string | null; to?: string | null };
export const CONFLICT_FROM = "conflict_log c LEFT JOIN rera_registrations r ON c.entity IN ('project','rera','rera_registration') AND r.rera_id = c.entity_id";

export function openConflictWhere(kind: ConflictKind, f: ConflictFilter = {}): Where {
  const w = new Where([OPEN, KIND_SQL[kind]]);
  w.addIf(f.source, "c.source_b = ?", f.source);
  w.search(["c.entity_id", "c.field", "c.value_a", "c.value_b", "r.registered_name"], f.q ?? "");
  w.dateRange("c.created_at", f.from ?? null, f.to ?? null);
  return w;
}

export async function listOpenConflicts(kind: ConflictKind, page = 1, perPage = 50, f: ConflictFilter = {}): Promise<{ rows: ConflictRow[]; total: number }> {
  const w = openConflictWhere(kind, f);
  const [[{ n }], rows] = await Promise.all([
    query<{ n: number }>(`SELECT COUNT(*) n FROM ${CONFLICT_FROM} WHERE ${w.sql}`, w.params),
    query<RowDataPacket>(
      `SELECT c.id, c.entity, c.entity_id, c.field, c.value_a, c.source_a, c.value_b, c.source_b, c.resolution, c.created_at,
              r.registered_name, r.project_id
         FROM ${CONFLICT_FROM}
        WHERE ${w.sql}
        ORDER BY c.id DESC LIMIT ? OFFSET ?`,
      [...w.params, perPage, (page - 1) * perPage],
    ),
  ]);
  return {
    total: Number(n),
    rows: rows.map((r) => ({
      id: Number(r.id), entity: r.entity, entityId: r.entity_id, field: r.field, valueA: r.value_a, sourceA: r.source_a, valueB: r.value_b, sourceB: r.source_b,
      resolution: r.resolution, createdAt: String(r.created_at), projectName: r.registered_name ?? null, projectId: r.project_id == null ? null : Number(r.project_id),
    })),
  };
}

export async function conflictCounts(): Promise<Record<ConflictKind, number>> {
  const [r] = await query<{ loc: number; other: number }>(
    `SELECT COALESCE(SUM(${KIND_SQL.location}),0) loc, COALESCE(SUM(${KIND_SQL.other}),0) other FROM conflict_log c WHERE ${OPEN}`,
  );
  return { location: Number(r.loc), other: Number(r.other) };
}

/** Resolve an open conflict. A note is required unless MahaRERA wins (the default rule). */
export async function resolveConflict(id: number, resolution: Resolution, note: string, actorId: number): Promise<void> {
  if (!RESOLUTIONS.includes(resolution)) throw new Error("Choose a resolution.");
  const n = cleanText(note, 1000);
  if (resolution !== "maharera_wins" && !n) throw new Error("Add a note explaining why MahaRERA does not win here.");
  await inTransaction(async (conn) => {
    const [r] = await conn.query<RowDataPacket[]>("SELECT entity, entity_id, field, resolution, value_a, value_b FROM conflict_log WHERE id = ? FOR UPDATE", [id]);
    if (!r.length) throw new Error("Conflict not found.");
    if (r[0].resolution != null && r[0].resolution !== "manual") throw new Error("This conflict was already resolved.");
    await conn.query(
      "UPDATE conflict_log SET resolution = ?, resolution_note = ?, resolved_by = ?, resolved_at = UTC_TIMESTAMP() WHERE id = ?",
      [resolution, n, actorId, id],
    );
    await audit(conn, actorId, "sources.conflict_resolve", "conflict_log", id, {
      entity: r[0].entity, entityId: r[0].entity_id, field: r[0].field, from: r[0].resolution, to: resolution, note: n,
    });
  });
}

export async function sourceRegistry() {
  return query<{ code: string; name: string; agent: string; access: string; notes: string | null; base_url: string | null }>(
    "SELECT code, name, agent, access, notes, base_url FROM source_registry WHERE agent IN ('E','F','H') ORDER BY agent, code",
  );
}

export async function recentSourceImports(limit = 15) {
  return query<{ id: number; action: string; diff_json: string | null; created_at: string; email: string | null }>(
    `SELECT a.id, a.action, a.diff_json, a.created_at, COALESCE(u.email, u.phone) email FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
      WHERE a.action LIKE 'sources.%' ORDER BY a.id DESC LIMIT ?`,
    [limit],
  );
}

/** Distinct "other source" codes of open conflicts (allowlist for the source filter). */
export async function conflictSources(): Promise<string[]> {
  return (await query<{ s: string }>(`SELECT DISTINCT c.source_b s FROM conflict_log c WHERE ${OPEN} AND c.source_b IS NOT NULL ORDER BY s`)).map((r) => r.s);
}
