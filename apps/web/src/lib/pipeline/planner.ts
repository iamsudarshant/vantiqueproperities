import "server-only";
/**
 * Planner: turns a list of RERA IDs (or the whole registry, or a pilot sample) into pipeline_batches and
 * pipeline_jobs for one phase.
 *   - input is validated with RERA_ID_PATTERN (see ./validate.ts); rejects go to data/pipeline/input_rejects.csv
 *   - batches of 500 entities, priority active → extended → completed → lapsed/revoked (rera_registrations.status)
 *   - jobs are upserted idempotently on (phase, entity_id, source): re-planning never duplicates or resets a job
 *   - per-promoter sources (MCA, courts…) get one job per developer, in the batch where it first appears
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";
import { getAgent, type EntityType } from "./agent";
import { BATCH_SIZE, STATUS_PRIORITY_SQL, defaultEntityType, phaseDef } from "./phases";
import { rejectsCsvPath, toCsv } from "./paths";
import { validateReraIds, type InputReject } from "./validate";

export const REFERENCE_RERA_ID = "P51800046272";

type RegRow = { rera_id: string; developer_id: number | null; status: string; project_type: string | null };

export type PlanOptions = {
  phase: number;
  /** Explicit RERA IDs (validated). */
  reraIds?: readonly string[];
  /** Pilot sample of this size (includes the reference project). */
  pilot?: number;
  /** Cap on the number of projects planned (registry order). */
  limit?: number;
  /** Only these source codes. */
  sources?: readonly string[];
  dryRun?: boolean;
  /** Write rejects to data/pipeline/input_rejects.csv (default true when reraIds are given). */
  writeRejects?: boolean;
};

export type PlannedBatch = { id: number | null; batchNo: number; entities: number; jobsNew: number };
export type PlanResult = {
  phase: number;
  projects: number;
  promoters: number;
  sources: { code: string; agent: string; access: string; entityType: EntityType }[];
  jobsNew: number;
  jobsExisting: number;
  batches: PlannedBatch[];
  rejects: InputReject[];
  rejectsPath: string | null;
  sample: { rera_id: string; category: string; status: string; project_type: string | null }[] | null;
  dryRun: boolean;
};

/* ---------------------------------------------------------------- pilot sample */

const PILOT_CATEGORIES: { label: string; where: string; share: number }[] = [
  { label: "ongoing (active)", where: "r.status = 'ongoing'", share: 8 },
  { label: "ongoing extended", where: "r.status = 'ongoing_extended'", share: 6 },
  { label: "completed", where: "r.status = 'completed'", share: 8 },
  { label: "lapsed", where: "r.status = 'lapsed'", share: 6 },
  { label: "revoked (deregistered)", where: "r.status = 'deregistered'", share: 4 },
  { label: "abeyance", where: "r.status = 'abeyance'", share: 2 },
  { label: "plotted", where: "r.project_type = 'plotted'", share: 4 },
  { label: "commercial", where: "r.project_type = 'commercial'", share: 4 },
  { label: "mixed use", where: "r.project_type = 'mixed'", share: 3 },
  { label: "large (≥ 500 units, likely multi-building)", where: "r.total_units >= 500", share: 4 },
];

/**
 * A deterministic, mixed pilot sample: the reference project plus quotas per status / type
 * (spec Phase 0 step 3). Order within a category is CRC32(rera_id), i.e. stable pseudo-random.
 */
export async function selectPilotSample(n = 50): Promise<{ rera_id: string; category: string; status: string; project_type: string | null }[]> {
  const out: { rera_id: string; category: string; status: string; project_type: string | null }[] = [];
  const taken = new Set<string>();
  const [ref] = await pool().query<RowDataPacket[]>("SELECT rera_id, status, project_type FROM rera_registrations WHERE rera_id = ?", [REFERENCE_RERA_ID]);
  if (ref.length) {
    out.push({ rera_id: ref[0].rera_id, category: "reference (Sushanku Avenue 36)", status: ref[0].status, project_type: ref[0].project_type });
    taken.add(ref[0].rera_id);
  }
  const totalShare = PILOT_CATEGORIES.reduce((s, c) => s + c.share, 0);
  const scale = (n - out.length) / totalShare;
  for (const c of PILOT_CATEGORIES) {
    if (out.length >= n) break;
    const k = Math.max(1, Math.round(c.share * scale));
    const [rows] = await pool().query<RowDataPacket[]>(
      `SELECT r.rera_id, r.status, r.project_type FROM rera_registrations r
       WHERE ${c.where} ${taken.size ? "AND r.rera_id NOT IN (?)" : ""}
       ORDER BY CRC32(r.rera_id), r.rera_id LIMIT ?`,
      taken.size ? [[...taken], k] : [k],
    );
    for (const r of rows) {
      if (out.length >= n) break;
      out.push({ rera_id: r.rera_id, category: c.label, status: r.status, project_type: r.project_type });
      taken.add(r.rera_id);
    }
  }
  if (out.length < n) {
    const [rows] = await pool().query<RowDataPacket[]>(
      `SELECT r.rera_id, r.status, r.project_type FROM rera_registrations r ${taken.size ? "WHERE r.rera_id NOT IN (?)" : ""}
       ORDER BY CRC32(r.rera_id) LIMIT ?`,
      taken.size ? [[...taken], n - out.length] : [n - out.length],
    );
    for (const r of rows) out.push({ rera_id: r.rera_id, category: "other", status: r.status, project_type: r.project_type });
  }
  return out;
}

/* ---------------------------------------------------------------- planning */

async function loadRegistrations(opts: PlanOptions, rejects: InputReject[]): Promise<RegRow[]> {
  const cols = "r.rera_id, r.developer_id, r.status, r.project_type";
  if (opts.reraIds) {
    if (!opts.reraIds.length) return [];
    const [rows] = await pool().query<RowDataPacket[]>(
      `SELECT ${cols} FROM rera_registrations r WHERE r.rera_id IN (?) ORDER BY ${STATUS_PRIORITY_SQL}, r.rera_id`,
      [opts.reraIds],
    );
    const found = new Set(rows.map((r) => r.rera_id as string));
    opts.reraIds.forEach((id, i) => {
      if (!found.has(id)) rejects.push({ line: i + 1, input: id, reason: "not_in_registry" });
    });
    return (opts.limit ? rows.slice(0, opts.limit) : rows) as RegRow[];
  }
  const [rows] = await pool().query<RowDataPacket[]>(
    `SELECT ${cols} FROM rera_registrations r ORDER BY ${STATUS_PRIORITY_SQL}, r.registration_date DESC, r.rera_id ${opts.limit ? "LIMIT ?" : ""}`,
    opts.limit ? [opts.limit] : [],
  );
  return rows as RegRow[];
}

export async function writeRejectsCsv(rejects: readonly InputReject[]): Promise<string> {
  const file = rejectsCsvPath();
  await mkdir(path.dirname(file), { recursive: true });
  const at = new Date().toISOString();
  await writeFile(file, toCsv(["position", "input", "reason", "checked_at_utc"], rejects.map((r) => [r.line, r.input, r.reason, at])));
  return file;
}

type Candidate = { entityType: EntityType; entityId: string; source: string; agent: string };

export async function planPhase(opts: PlanOptions): Promise<PlanResult> {
  const def = phaseDef(opts.phase);
  const rejects: InputReject[] = [];
  let reraIds = opts.reraIds ? [...opts.reraIds] : undefined;
  if (reraIds) {
    const v = validateReraIds(reraIds);
    rejects.push(...v.rejects);
    reraIds = v.valid;
  }
  let sample: PlanResult["sample"] = null;
  if (opts.pilot) {
    sample = await selectPilotSample(opts.pilot);
    reraIds = sample.map((s) => s.rera_id);
  }
  const regs = await loadRegistrations({ ...opts, reraIds }, rejects);

  const [srcRows] = await pool().query<RowDataPacket[]>(
    "SELECT code, agent, access FROM source_registry WHERE agent IN (?) ORDER BY agent, code",
    [[...def.agents]],
  );
  const sources = srcRows
    .filter((s) => !opts.sources || opts.sources.includes(s.code))
    .map((s) => ({
      code: s.code as string,
      agent: s.agent as string,
      access: s.access as string,
      entityType: getAgent(opts.phase, s.code)?.entityType ?? defaultEntityType(s.code),
    }));
  const reraSources = sources.filter((s) => s.entityType === "rera");
  const promoterSources = sources.filter((s) => s.entityType === "promoter");

  // Chunks of ≤ 500 primary entities, in priority order.
  type Chunk = { entities: number; jobs: Candidate[] };
  const chunks: Chunk[] = [];
  const seenPromoters = new Set<string>();
  let promoterCount = 0;
  const promoterJobs = (devId: number | null): Candidate[] => {
    if (devId == null) return [];
    const id = String(devId);
    if (seenPromoters.has(id)) return [];
    seenPromoters.add(id);
    promoterCount++;
    return promoterSources.map((s) => ({ entityType: "promoter" as const, entityId: id, source: s.code, agent: s.agent }));
  };
  if (reraSources.length) {
    for (let i = 0; i < regs.length; i += BATCH_SIZE) {
      const part = regs.slice(i, i + BATCH_SIZE);
      const jobs: Candidate[] = [];
      for (const r of part) {
        for (const s of reraSources) jobs.push({ entityType: "rera", entityId: r.rera_id, source: s.code, agent: s.agent });
        jobs.push(...promoterJobs(r.developer_id));
      }
      chunks.push({ entities: part.length, jobs });
    }
  } else if (promoterSources.length) {
    const ordered: Candidate[][] = [];
    for (const r of regs) {
      const j = promoterJobs(r.developer_id);
      if (j.length) ordered.push(j);
    }
    for (let i = 0; i < ordered.length; i += BATCH_SIZE) {
      const part = ordered.slice(i, i + BATCH_SIZE);
      chunks.push({ entities: part.length, jobs: part.flat() });
    }
  }

  const result: PlanResult = {
    phase: opts.phase,
    projects: regs.length,
    promoters: promoterCount,
    sources,
    jobsNew: 0,
    jobsExisting: 0,
    batches: [],
    rejects,
    rejectsPath: null,
    sample,
    dryRun: !!opts.dryRun,
  };

  for (const chunk of chunks) {
    if (!chunk.jobs.length) continue;
    const ids = [...new Set(chunk.jobs.map((j) => j.entityId))];
    const [existing] = await pool().query<RowDataPacket[]>(
      "SELECT entity_id, source FROM pipeline_jobs WHERE phase = ? AND entity_id IN (?)",
      [opts.phase, ids],
    );
    const have = new Set(existing.map((e) => `${e.entity_id}|${e.source}`));
    const fresh = chunk.jobs.filter((j) => !have.has(`${j.entityId}|${j.source}`));
    result.jobsExisting += chunk.jobs.length - fresh.length;
    if (!fresh.length) continue;
    if (opts.dryRun) {
      result.jobsNew += fresh.length;
      result.batches.push({ id: null, batchNo: result.batches.length + 1, entities: chunk.entities, jobsNew: fresh.length });
      continue;
    }
    const conn = await pool().getConnection();
    try {
      await conn.beginTransaction();
      const [[mx]] = await conn.query<RowDataPacket[]>("SELECT COALESCE(MAX(batch_no), 0) AS m FROM (SELECT batch_no FROM pipeline_batches WHERE phase = ? FOR UPDATE) b", [opts.phase]);
      const batchNo = Number(mx.m) + 1;
      const planStats = {
        plan: {
          planned_at: new Date().toISOString(),
          entities: chunk.entities,
          jobs: fresh.length,
          by_source: fresh.reduce<Record<string, number>>((m, j) => ((m[j.source] = (m[j.source] ?? 0) + 1), m), {}),
          ...(sample ? { pilot_sample: sample.filter((s) => ids.includes(s.rera_id)) } : {}),
        },
      };
      const [ins] = await conn.query<import("@/lib/pg-compat").ResultSetHeader>(
        "INSERT INTO pipeline_batches (phase, batch_no, size, status, stats_json) VALUES (?, ?, ?, 'planned', ?)",
        [opts.phase, batchNo, chunk.entities, JSON.stringify(planStats)],
      );
      const batchId = ins.insertId;
      for (let i = 0; i < fresh.length; i += 1000) {
        const part = fresh.slice(i, i + 1000);
        const [r] = await conn.query<import("@/lib/pg-compat").ResultSetHeader>(
          `INSERT INTO pipeline_jobs (phase, agent, entity_type, entity_id, source, batch_id, status)
           VALUES ? ON DUPLICATE KEY UPDATE batch_id = COALESCE(batch_id, VALUES(batch_id))`,
          [part.map((j) => [opts.phase, j.agent, j.entityType, j.entityId, j.source, batchId, "queued"])],
        );
        void r;
      }
      await conn.commit();
      result.jobsNew += fresh.length;
      result.batches.push({ id: batchId, batchNo, entities: chunk.entities, jobsNew: fresh.length });
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
  }

  if (rejects.length && opts.writeRejects !== false && !opts.dryRun) result.rejectsPath = await writeRejectsCsv(rejects);
  return result;
}
