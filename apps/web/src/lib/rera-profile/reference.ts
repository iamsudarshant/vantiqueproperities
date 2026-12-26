import "server-only";
import { linkPromoter, upsertBuildings, upsertDetails, upsertParking, inTx, type CaptureMeta, type SaveResult } from "./core";
import { indexDocument } from "./documents";

/**
 * Pilot reference for P51800046272 (Sushanku Avenue 36), EXACTLY the values in
 * prompt/rera_enrichment_multi_agent_prompt.md → "Reference check for P51800046272". Nothing else is invented:
 *   - the building name is not given → 'Building 1 (name not captured)';
 *   - "51 closed/covered four-wheeler, 204 total" → one parking row (type 'Closed / covered', four_wheeler 51, total 204);
 *   - directors and promoter type belong to Agents C/D → only the promoter link is stored (promoter_projects);
 *   - "secured loan document uploaded 17/10/2025" → an index-only document row (no file);
 *   - extension count is not stated → left null.
 */
export const PILOT_RERA_ID = "P51800046272";
export const PILOT_SOURCE_NAME = "Owner-supplied reference (MahaRERA page values, prompt/rera_enrichment_multi_agent_prompt.md)";
export const PILOT_SOURCE_REF = "prompt/rera_enrichment_multi_agent_prompt.md#reference-check-for-p51800046272";
export const PILOT_LOCATION_REF = "MahaRERA page (owner-supplied reference)";
export const PILOT_PROMOTER = "SUSHANKU REALTY PRIVATE LIMITED";

export const PILOT_REFERENCE = {
  details: {
    land_area_sqm: 1487.32,
    sanctioned_builtup_sqm: 12669.55,
    cts_survey_no: "268A/1",
    latitude: 19.1602527,
    longitude: 72.8400458,
    litigation_declared: false,
    has_financial_encumbrance: true,
    original_completion: "2025-12-31",
    revised_completion: "2026-11-30",
  },
  buildings: [{
    building_name: "Building 1 (name not captured)",
    wing: null,
    sanctioned_floors: 23,
    habitable_floors: 22,
    residential_units: 273,
    non_residential_units: 4,
    total_units: 277,
    cc_issued_upto: "22nd floor",
  }],
  parking: [{ building_name: "Building 1 (name not captured)", parking_type: "Closed / covered", four_wheeler: 51, total: 204 }],
  encumbranceDocument: { category: "encumbrance" as const, docName: "Secured loan document", uploadedOn: "2025-10-17" },
} as const;

export type SeedReport = { details: SaveResult; buildings: SaveResult; parking: SaveResult; promoter: { developerId: number | null; linked: boolean }; document: { id: number; created: boolean } };

/** Idempotent: a second run changes nothing (provenance fetch times are refreshed). */
export async function seedPilotReference(): Promise<SeedReport> {
  const meta: CaptureMeta = {
    sourceNote: "Reference check for P51800046272 supplied by the owner in the enrichment spec (values read from the MahaRERA project page).",
    sourceUrl: null,
    confidence: 0.95,
    sourceName: PILOT_SOURCE_NAME,
    extractionMethod: "manual",
    userId: null,
    locationSourceRef: PILOT_LOCATION_REF,
    locationScore: 0.95,
  };
  const m = { ...meta, sourceNote: `${meta.sourceNote} [${PILOT_SOURCE_REF}]` };
  return inTx(async (c) => {
    const details = await upsertDetails(PILOT_RERA_ID, { ...PILOT_REFERENCE.details }, m, c);
    const buildings = await upsertBuildings(PILOT_RERA_ID, PILOT_REFERENCE.buildings.map((b) => ({ ...b })), m, { replace: false }, c);
    const parking = await upsertParking(PILOT_RERA_ID, PILOT_REFERENCE.parking.map((p) => ({ ...p })), m, { replace: false }, c);
    const promoter = await linkPromoter(PILOT_RERA_ID, PILOT_PROMOTER, m, c);
    const document = await indexDocument(PILOT_RERA_ID, {
      ...PILOT_REFERENCE.encumbranceDocument, sourceNote: m.sourceNote, sourceUrl: null, userId: null, sourceName: PILOT_SOURCE_NAME, confidence: 0.95,
    }, c);
    return { details, buildings, parking, promoter, document };
  });
}
