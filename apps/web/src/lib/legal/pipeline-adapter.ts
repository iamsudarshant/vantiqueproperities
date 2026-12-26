/**
 * Pipeline adapters for the automated legal sources (Agent E, phases 0 and 4), registered with the orchestrator.
 * Listed in src/lib/pipeline/adapters.ts → ADAPTER_MODULES.
 *
 * One task = one promoter (developers.id) × one IBBI list. The lists are crawled politely in bulk by
 * `npm run legal:collect` (≈ 550 pages instead of 13.6k × 3 per-name searches); the adapter matches the promoter
 * against the stored snapshot. If the list has no complete pass younger than SNAPSHOT_MAX_AGE_DAYS the task fails
 * with `snapshot_missing` / `snapshot_stale` (retried later) - it never reports "not found" on a missing snapshot.
 *
 * Only exact matches (CIN/LLPIN, or exact normalised company/LLP name) are accepted; name candidates go to the
 * review queue (/admin/legal). See ./match.ts.
 */
import "server-only";
import type { RowDataPacket } from "@/lib/pg-compat";
import { registerAgent, type AgentTask } from "@/lib/pipeline/agent";
import { emptyHandOff, istIso, type HandOff } from "@/lib/pipeline/contract";
import { query } from "@/lib/db";
import { normalisePromoterName } from "@/lib/entities/normalise";
import { IBBI_PARSER_VERSION, IBBI_SOURCES, type IbbiSource } from "./ibbi-parse";
import { buildDevIndex, looseCore, matchRecord, splitForm, MIN_CORE, type LegalMatch } from "./match";
import { caseLabel, loadDevRefs, SOURCE_SHORT_NAME, upsertMatchRows, writeLegalCheck, type SourceRecordRow } from "./store";

export const SNAPSHOT_MAX_AGE_DAYS = 14;

type Snapshot = {
  completedAt: string;
  byId: Map<number, SourceRecordRow>;
  byKey: Map<string, SourceRecordRow[]>;
  byCin: Map<string, SourceRecordRow[]>;
  byCore: Map<string, SourceRecordRow[]>;
  byLoose: Map<string, SourceRecordRow[]>;
  byFormer: Map<string, SourceRecordRow[]>;
};

const snapshots = new Map<string, Promise<Snapshot | null>>();

const push = <V>(m: Map<string, V[]>, k: string, v: V) => {
  const a = m.get(k);
  if (a) a.push(v);
  else m.set(k, [v]);
};

/** The source's records indexed for per-promoter lookups (loaded once per process and completed pass). */
async function loadSnapshot(source: IbbiSource): Promise<Snapshot | null> {
  const [st] = await query<{ completed_at: string | null }>("SELECT completed_at FROM legal_crawl_state WHERE source_code = ?", [source]);
  const completedAt = st?.completed_at ?? null;
  if (!completedAt) return null;
  const cacheKey = `${source}|${completedAt}`;
  let p = snapshots.get(cacheKey);
  if (!p) {
    p = (async () => {
      const rows = await query<SourceRecordRow & RowDataPacket>(
        `SELECT id, source_code, forum, case_type, case_no, subject_name, name_key, cin, applicant, DATE_FORMAT(record_date, '%Y-%m-%d') record_date,
                status_text, document_url, list_url, fetched_at, extraction_method
           FROM legal_source_records WHERE source_code = ?`,
        [source],
      );
      const snap: Snapshot = { completedAt, byId: new Map(), byKey: new Map(), byCin: new Map(), byCore: new Map(), byLoose: new Map(), byFormer: new Map() };
      for (const r of rows) {
        snap.byId.set(Number(r.id), r);
        push(snap.byKey, r.name_key, r);
        if (r.cin) push(snap.byCin, r.cin.toUpperCase(), r);
        const { core, form } = splitForm(r.name_key);
        if (form && core.length >= MIN_CORE) push(snap.byCore, core, r);
        const lc = looseCore(r.subject_name);
        if (lc.length >= MIN_CORE) push(snap.byLoose, lc, r);
        for (const f of normalisePromoterName(r.subject_name).formerNames) push(snap.byFormer, f.key, r);
      }
      return snap;
    })();
    snapshots.set(cacheKey, p);
  }
  return p;
}

async function runForPromoter(source: IbbiSource, task: AgentTask): Promise<HandOff> {
  const snap = await loadSnapshot(source);
  if (!snap) return emptyHandOff(task.taskId, "failed", { error_code: "snapshot_missing", notes: `${source}: no complete crawl pass yet; run npm run legal:collect` });
  const ageDays = (Date.now() - Date.parse(`${snap.completedAt.replace(" ", "T")}Z`)) / 86_400_000;
  if (ageDays > SNAPSHOT_MAX_AGE_DAYS) {
    return emptyHandOff(task.taskId, "failed", { error_code: "snapshot_stale", notes: `${source}: last complete pass ${snap.completedAt} UTC is older than ${SNAPSHOT_MAX_AGE_DAYS} days` });
  }
  const devId = Number(task.entityId);
  const [dev] = await loadDevRefs([devId]);
  if (!dev) return emptyHandOff(task.taskId, "failed", { error_code: "promoter_not_found", notes: `developers.id ${task.entityId} not found` });

  const key = normalisePromoterName(dev.legalName).key;
  const { core, form } = splitForm(key);
  const candidates = new Map<number, SourceRecordRow>();
  const addAll = (rows: SourceRecordRow[] | undefined) => rows?.forEach((r) => candidates.set(Number(r.id), r));
  addAll(snap.byKey.get(key));
  for (const c of dev.cins) addAll(snap.byCin.get(c));
  if (form && core.length >= MIN_CORE) addAll(snap.byCore.get(core));
  const lc = looseCore(dev.legalName);
  if (form && lc.length >= MIN_CORE) addAll(snap.byLoose.get(lc));
  addAll(snap.byFormer.get(key));

  const idx = buildDevIndex([dev]);
  const found: { match: LegalMatch; record: SourceRecordRow }[] = [];
  for (const r of candidates.values()) {
    for (const m of matchRecord({ id: Number(r.id), subjectName: r.subject_name, nameKey: r.name_key, cin: r.cin }, idx)) found.push({ match: m, record: r });
  }
  const checked = `checked: ${SOURCE_SHORT_NAME[source] ?? source} (complete list pass ${snap.completedAt} UTC), exact legal name / CIN, parser ${IBBI_PARSER_VERSION}`;
  if (!found.length) {
    return emptyHandOff(task.taskId, "not_found", { notes: `${checked}: no record` });
  }
  const records = found.map(({ match: m, record: r }) => ({
    legal_record_id: Number(r.id),
    developer_id: m.developerId,
    forum: r.forum,
    case_no: caseLabel(r),
    case_type: r.case_type,
    order_date: r.record_date,
    status: r.status_text,
    match_kind: m.kind,
    match_note: m.note,
    review_status: m.kind === "review" ? "pending" : "accepted",
    _provenance: {
      source_name: SOURCE_SHORT_NAME[source] ?? source,
      source_url: r.document_url ?? r.list_url,
      fetched_at: istIso(new Date(`${String(r.fetched_at).replace(" ", "T")}Z`)),
      confidence: m.confidence,
      extraction_method: "html" as const,
    },
  }));
  const exact = found.filter((f) => f.match.kind !== "review").length;
  return {
    task_id: task.taskId,
    status: "done",
    error_code: null,
    notes: `${checked}: ${exact} exact, ${found.length - exact} for review`,
    records: { litigation: records },
    conflicts: [],
    raw_evidence_paths: [],
  };
}

function registerIbbi(source: IbbiSource, name: string) {
  registerAgent({
    code: "E",
    phase: [0, 4],
    source,
    entityType: "promoter",
    name,
    parserVersion: IBBI_PARSER_VERSION,
    expectedFields: { litigation: ["forum", "case_no", "case_type", "order_date", "status"] },
    run: (task) => runForPromoter(source, task),
    async persist(handoff, task, conn) {
      const devId = Number(task.entityId);
      const snap = await loadSnapshot(source);
      const rows = (handoff.records.litigation ?? []) as unknown as { legal_record_id: number; developer_id: number; match_kind: LegalMatch["kind"]; match_note: string }[];
      const byId = snap?.byId ?? new Map<number, SourceRecordRow>();
      const items = rows
        .map((r) => ({ record: byId.get(r.legal_record_id), match: { recordId: r.legal_record_id, developerId: r.developer_id, kind: r.match_kind, confidence: r.match_kind === "cin" ? 0.9 : r.match_kind === "legal_name" ? 0.7 : 0.4, note: r.match_note } }))
        .filter((x): x is { record: SourceRecordRow; match: LegalMatch } => !!x.record);
      await upsertMatchRows(conn, items);
      if (snap) {
        await writeLegalCheck(conn, devId, source, snap.completedAt, items.filter((i) => i.match.kind !== "review").length, items.filter((i) => i.match.kind === "review").length);
      }
      return items.length ? ["litigation", "legal_checks"] : ["legal_checks"];
    },
  });
}

registerIbbi("ibbi_public_announcements", "IBBI public announcements (CIRP / liquidation)");
registerIbbi("ibbi_claims", "IBBI claims list (CIN)");
registerIbbi("ibbi_nclt_orders", "NCLT orders published by IBBI");

/**
 * Routing-only registrations: these sources are never fetched (manual_only / blocked / licensed without a key), but
 * they work per promoter, so the planner should create one task per promoter rather than one per project.
 * If INDIAN_KANOON_API_TOKEN is ever set, the task fails with adapter_not_implemented until an API adapter is written.
 */
for (const source of ["indian_kanoon"] as const) {
  registerAgent({
    code: "E",
    phase: [0, 4],
    source,
    entityType: "promoter",
    name: "Indian Kanoon (licensed API; not built)",
    credentialEnv: "INDIAN_KANOON_API_TOKEN",
    run: async (task) => emptyHandOff(task.taskId, "failed", { error_code: "adapter_not_implemented", notes: "Indian Kanoon API adapter not built yet (owner decision pending)" }),
  });
}

export const LEGAL_PIPELINE_SOURCES = [...IBBI_SOURCES, "indian_kanoon"];
