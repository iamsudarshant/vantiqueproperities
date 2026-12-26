/**
 * Source adapters for Agents A/B, returning the spec's AGENT HAND-OFF CONTRACT
 * (prompt/rera_enrichment_multi_agent_prompt.md). Pure: the orchestrator persists the result.
 *
 * `maharera_portal` is manual_only (source_registry): the project pages live in a JS single-page app with no documented
 * public API, robots.txt returns 403, and reverse-engineering private endpoints or bypassing a CAPTCHA is not allowed
 * (spec rules 5–6). The adapter therefore never makes a network request: it returns status 'blocked_auth' with
 * error_code 'NO_PUBLIC_API', and the orchestrator queues the task for manual capture at /admin/rera/{rera_no}.
 *
 * If MahaRERA publishes an official bulk data release or API, implement `OfficialReleaseReader` (see docs/RERA_PROFILE.md)
 * and pass it to `mahareraPortalAdapter`: records it returns are written through the same core.ts upserts with
 * extraction_method 'api' and the release URL as source_ref.
 */
import type { AgentInput, BuildingInput, DetailsInput, ParkingInput, ProfessionalInput, UnitTypeInput } from "./validate";
import { normalizeReraId, toIstIso } from "./validate";

export type TaskStatus = "done" | "partial" | "not_found" | "failed" | "blocked_captcha" | "blocked_auth";
export type Provenance = { source_name: string; source_url: string; fetched_at: string; confidence: number; extraction_method: "html" | "api" | "pdf_text" | "pdf_ocr" | "manual" };
export type HandoffResult = {
  task_id: string;
  status: TaskStatus;
  records: Record<string, (Record<string, unknown> & { _provenance: Provenance })[]>;
  conflicts: unknown[];
  raw_evidence_paths: string[];
  error_code: string | null;
  notes: string;
};

/** What an official release must provide per project (all sections optional; null = not published). */
export type OfficialProjectRecord = {
  details?: DetailsInput;
  buildings?: BuildingInput[];
  unitTypes?: UnitTypeInput[];
  parking?: ParkingInput[];
  professionals?: ProfessionalInput[];
  agents?: AgentInput[];
  documents?: { category: string; name: string; uploadedOn: string | null; url: string | null }[];
  sourceUrl: string;           // URL of the release file / API response
  rawEvidencePath?: string;    // where the orchestrator stored the raw file (raw/maharera_official/{rera}/{ts}.json)
};
export interface OfficialReleaseReader {
  /** Name shown in provenance, e.g. "MahaRERA open data release 2027-01". */
  readonly sourceName: string;
  /** Look up one project; null when the release does not contain it. Must only read official, licensed data. */
  get(reraId: string): Promise<OfficialProjectRecord | null>;
}

export const MAHARERA_PORTAL = {
  code: "maharera_portal",
  agent: "A",
  phase: 1,
  manualCaptureUrl: (reraId: string) => `/admin/rera/${reraId}`,
} as const;

function emptyResult(taskId: string, status: TaskStatus, errorCode: string | null, notes: string): HandoffResult {
  return { task_id: taskId, status, records: {}, conflicts: [], raw_evidence_paths: [], error_code: errorCode, notes };
}

export function mahareraPortalAdapter(reader?: OfficialReleaseReader) {
  return {
    source: MAHARERA_PORTAL.code,
    async run(reraNoRaw: string): Promise<HandoffResult> {
      const reraId = normalizeReraId(reraNoRaw);
      const taskId = `phase1:${reraId ?? String(reraNoRaw).trim()}:${MAHARERA_PORTAL.code}`;
      if (!reraId) return emptyResult(taskId, "failed", "INVALID_RERA_NO", "Expected P5 followed by 10 digits.");
      if (!reader) {
        return emptyResult(taskId, "blocked_auth", "NO_PUBLIC_API",
          `MahaRERA has no public API and robots.txt disallows crawling; no automated request was made. Capture manually at ${MAHARERA_PORTAL.manualCaptureUrl(reraId)}.`);
      }
      const rec = await reader.get(reraId);
      if (!rec) return emptyResult(taskId, "not_found", null, `${reader.sourceName} does not contain ${reraId}.`);
      const prov: Provenance = { source_name: reader.sourceName, source_url: rec.sourceUrl, fetched_at: toIstIso(), confidence: 0.95, extraction_method: "api" };
      const tag = <T extends object>(rows: T[] | undefined) => (rows ?? []).map((r) => ({ ...(r as Record<string, unknown>), rera_no: reraId, _provenance: prov }));
      const records: HandoffResult["records"] = {
        project: rec.details ? tag([rec.details]) : [],
        building: tag(rec.buildings),
        unit_type: tag(rec.unitTypes),
        parking: tag(rec.parking),
        professional: tag(rec.professionals),
        agent: tag(rec.agents),
        document: tag(rec.documents),
      };
      const filled = Object.values(records).filter((r) => r.length).length;
      return {
        task_id: taskId, status: filled === 0 ? "not_found" : rec.details && rec.buildings?.length ? "done" : "partial",
        records, conflicts: [], raw_evidence_paths: rec.rawEvidencePath ? [rec.rawEvidencePath] : [], error_code: null, notes: "",
      };
    },
  };
}
