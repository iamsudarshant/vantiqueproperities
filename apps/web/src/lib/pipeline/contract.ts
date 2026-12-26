/**
 * AGENT HAND-OFF CONTRACT (prompt/rera_enrichment_multi_agent_prompt.md → "AGENT HAND-OFF CONTRACT").
 * Every agent returns exactly one HandOff per task. The orchestrator validates it with `parseHandOff`
 * before anything is written; an invalid hand-off fails the job with error_code `contract_violation`.
 *
 * Pure module (no database, no server-only), safe to import from adapters, scripts and tests.
 */
import { z } from "zod";

export const HANDOFF_STATUSES = ["done", "partial", "not_found", "failed", "blocked_captcha", "blocked_auth"] as const;
export type HandOffStatus = (typeof HANDOFF_STATUSES)[number];

/** The spec's five methods, plus `import` (bulk files such as the AskRera CSV), which field_provenance also allows. */
export const EXTRACTION_METHODS = ["html", "api", "pdf_text", "pdf_ocr", "manual", "import"] as const;
export type ExtractionMethod = (typeof EXTRACTION_METHODS)[number];

export const AGENT_CODES = ["A", "B", "C", "D", "E", "F", "G", "H", "Q"] as const;
export type AgentCode = (typeof AGENT_CODES)[number];

/** ISO 8601 with the IST offset, e.g. 2026-11-17T15:04:05+05:30 (fractional seconds optional). */
export const IST_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?\+05:30$/;
/** `phase1:P51800046272:maharera_portal`; the middle part is a RERA ID, a developer id or a group id. */
export const TASK_ID_RE = /^phase(\d{1,2}):([A-Za-z0-9_-]{1,64}):([a-z0-9_]{1,64})$/;
const FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const TABLE_RE = /^[a-z_][a-z0-9_]{0,63}$/;

const IST_OFFSET_MS = 330 * 60_000;

/** A timestamp as ISO 8601 in IST (+05:30), the format every `_provenance.fetched_at` uses. */
export function istIso(d: Date = new Date()): string {
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().replace("Z", "+05:30");
}

/** ISO timestamp (any offset) → `YYYY-MM-DD HH:MM:SS` in UTC, for DATETIME columns (connections run in UTC). */
export function toUtcSql(iso: string | Date): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  if (Number.isNaN(d.getTime())) throw new Error(`Invalid timestamp: ${String(iso)}`);
  return d.toISOString().slice(0, 19).replace("T", " ");
}

export function taskId(phase: number, entityId: string, source: string): string {
  return `phase${phase}:${entityId}:${source}`;
}

export function parseTaskId(id: string): { phase: number; entityId: string; source: string } | null {
  const m = TASK_ID_RE.exec(id);
  return m ? { phase: Number(m[1]), entityId: m[2], source: m[3] } : null;
}

const httpUrl = z.string().max(1000).refine((s) => {
  if (s === "") return true;
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}, "source_url must be an http(s) URL, or empty when there is none (manual entry)");

export const ProvenanceSchema = z
  .object({
    source_name: z.string().trim().min(1).max(200),
    source_url: httpUrl,
    fetched_at: z
      .string()
      .regex(IST_ISO_RE, "fetched_at must be ISO 8601 in IST, e.g. 2026-11-17T15:04:05+05:30")
      .refine((s) => !Number.isNaN(Date.parse(s)), "fetched_at is not a valid date"),
    confidence: z.number().min(0).max(1),
    extraction_method: z.enum(EXTRACTION_METHODS),
  })
  .strict();
export type Provenance = z.infer<typeof ProvenanceSchema>;

/** One output row: any field values plus a mandatory `_provenance`. Field names are snake_case. */
export const RecordSchema = z.looseObject({ _provenance: ProvenanceSchema }).superRefine((rec, ctx) => {
  for (const k of Object.keys(rec)) {
    if (k === "_provenance") continue;
    if (!FIELD_RE.test(k)) ctx.addIssue({ code: "custom", message: `invalid field name "${k}" (letters, digits, _; ≤ 64 chars)`, path: [k] });
    const v = (rec as Record<string, unknown>)[k];
    if (typeof v === "function" || typeof v === "symbol" || typeof v === "bigint") {
      ctx.addIssue({ code: "custom", message: `field "${k}" is not JSON-serialisable`, path: [k] });
    }
    if (typeof v === "number" && !Number.isFinite(v)) ctx.addIssue({ code: "custom", message: `field "${k}" is not a finite number`, path: [k] });
  }
});
export type PipelineRecord = z.infer<typeof RecordSchema>;

const scalar = z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]);

export const ConflictSchema = z
  .object({
    entity: z.string().min(1).max(40),
    entity_id: z.string().min(1).max(64),
    field: z.string().regex(FIELD_RE),
    value_a: scalar,
    source_a: z.string().min(1).max(200),
    value_b: scalar,
    source_b: z.string().min(1).max(200),
    resolution: z.enum(["maharera_wins", "manual", "accepted_b", "dismissed"]).nullable().optional(),
  })
  .strict();
export type HandOffConflict = z.infer<typeof ConflictSchema>;

export const HandOffSchema = z
  .object({
    task_id: z.string().regex(TASK_ID_RE, "task_id must look like phase1:P51800046272:maharera_portal"),
    status: z.enum(HANDOFF_STATUSES),
    records: z.record(z.string().regex(TABLE_RE, "table names are snake_case"), z.array(RecordSchema)),
    conflicts: z.array(ConflictSchema),
    raw_evidence_paths: z.array(z.string().min(1).max(500)),
    error_code: z.string().regex(/^[A-Za-z0-9_.:-]{1,80}$/, "error_code: letters, digits, _ . : -; ≤ 80 chars").nullable(),
    notes: z.string().max(4000),
  })
  .strict()
  .superRefine((h, ctx) => {
    const n = Object.values(h.records).reduce((s, rows) => s + rows.length, 0);
    if ((h.status === "failed" || h.status === "blocked_captcha" || h.status === "blocked_auth") && !h.error_code) {
      ctx.addIssue({ code: "custom", message: `status "${h.status}" requires an error_code`, path: ["error_code"] });
    }
    if ((h.status === "done" || h.status === "partial") && n === 0) {
      ctx.addIssue({ code: "custom", message: `status "${h.status}" requires at least one record (use not_found for an empty result)`, path: ["records"] });
    }
    if (h.status === "not_found" && !h.notes.trim()) {
      ctx.addIssue({ code: "custom", message: 'status "not_found" requires notes listing the sources checked (rule 4)', path: ["notes"] });
    }
    if ((h.status === "blocked_captcha" || h.status === "blocked_auth") && n > 0) {
      ctx.addIssue({ code: "custom", message: "a blocked task must not return records", path: ["records"] });
    }
  });
export type HandOff = z.infer<typeof HandOffSchema>;

export type ParseResult = { ok: true; handoff: HandOff } | { ok: false; error: string };

/** Validate an agent's output. `expectedTaskId` guards against an agent answering for a different task. */
export function parseHandOff(input: unknown, expectedTaskId?: string): ParseResult {
  const r = HandOffSchema.safeParse(input);
  if (!r.success) {
    const msg = r.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    return { ok: false, error: msg };
  }
  if (expectedTaskId && r.data.task_id !== expectedTaskId) {
    return { ok: false, error: `task_id ${r.data.task_id} does not match the dispatched task ${expectedTaskId}` };
  }
  return { ok: true, handoff: r.data };
}

/** Convenience builders for adapters. */
export function emptyHandOff(id: string, status: HandOffStatus, opts: { error_code?: string | null; notes?: string } = {}): HandOff {
  return { task_id: id, status, records: {}, conflicts: [], raw_evidence_paths: [], error_code: opts.error_code ?? null, notes: opts.notes ?? "" };
}

/** Field values of a record without its provenance. */
export function recordFields(rec: PipelineRecord): Record<string, unknown> {
  const { _provenance, ...rest } = rec as Record<string, unknown>;
  void _provenance;
  return rest;
}
