import { createConnection, type ResultSetHeader, type RowDataPacket } from "../src/lib/pg-compat";
import { E2E_DATABASE_URL } from "../playwright.config";

/**
 * Seeds projects for the rebrand / area-first / address / neighbour-pin / admin pin specs (E2E database only).
 * Idempotent: rows from a previous run are removed first.
 */
export const SEED = {
  dev: { slug: "e2e-vq-developers", name: "E2E VANTIQUE DEVELOPERS PRIVATE LIMITED" },
  // Highlighted project: Malad, MahaRERA address on file, approximate pin (±1 km).
  malad: { rera: "P51800098801", slug: "e2e-vq-isle-p51800098801", name: "E2E Vq Isle", lat: 19.203021, lng: 72.821975 },
  // Neighbours within ~300 m.
  n1: { rera: "P51800098802", slug: "e2e-vq-north-p51800098802", name: "E2E Vq North", lat: 19.2046, lng: 72.8226 },
  n2: { rera: "P51800098803", slug: "e2e-vq-east-p51800098803", name: "E2E Vq East", lat: 19.2024, lng: 72.8245 },
  // Elsewhere (Thane), listed after the priority areas.
  thane: { rera: "P51700098804", slug: "e2e-vq-thane-p51700098804", name: "E2E Vq Thane", lat: 19.2183, lng: 72.9781 },
  // No pin yet, MahaRERA-assessed: first in the "Unpinned projects" queue; used for click-to-pin.
  unpinned: { rera: "P51800098805", slug: "e2e-vq-pending-p51800098805", name: "E2E Vq Pending" },
};

export async function seedVantique(): Promise<{ maladId: number; unpinnedId: number }> {
  const c = await createConnection(E2E_DATABASE_URL);
  try {
    const all = [SEED.malad, SEED.n1, SEED.n2, SEED.thane, SEED.unpinned];
    await c.query("DELETE FROM rera_project_details WHERE rera_id IN (?)", [all.map((p) => p.rera)]);
    await c.query("DELETE FROM rera_registrations WHERE rera_id IN (?)", [all.map((p) => p.rera)]);
    await c.query("DELETE FROM location_candidates WHERE project_id IN (SELECT id FROM projects WHERE slug IN (?))", [all.map((p) => p.slug)]);
    await c.query("DELETE FROM project_locations WHERE project_id IN (SELECT id FROM projects WHERE slug IN (?))", [all.map((p) => p.slug)]);
    await c.query("DELETE FROM projects WHERE slug IN (?)", [all.map((p) => p.slug)]);
    await c.query("DELETE FROM developers WHERE slug = ?", [SEED.dev.slug]);
    const [dev] = await c.query<ResultSetHeader>(
      "INSERT INTO developers (legal_name, normalized_name, slug) VALUES (?, 'E2E VANTIQUE DEVELOPERS', ?)",
      [SEED.dev.name, SEED.dev.slug],
    );
    const [[src]] = await c.query<RowDataPacket[]>("SELECT id FROM sources WHERE code = 'askrera_maharera_projects'");
    const ids: Record<string, number> = {};
    for (const [key, p] of Object.entries(SEED)) {
      if (key === "dev") continue;
      const q = p as { rera: string; slug: string; name: string; lat?: number; lng?: number };
      const located = q.lat != null;
      const pincode = key === "thane" ? "400601" : "400095";
      const [r] = await c.query<ResultSetHeader>(
        `INSERT INTO projects (slug, seed_rera_id, name, developer_id, pincode, is_published, derived_status, latest_completion, total_units,
                               lat, lng, location_status, location_accuracy_m, area_rank)
         VALUES (?, ?, ?, ?, ?, 1, 'ongoing', '2028-06-30', 80, ?, ?, ?, ?, NULL)`,
        [q.slug, q.rera, q.name, dev.insertId, pincode, q.lat ?? null, q.lng ?? null, located ? "geocoded" : "pending", located ? (key === "malad" ? 1000 : 50) : null],
      );
      ids[key] = r.insertId;
      await c.query(
        `INSERT INTO rera_registrations (rera_id, project_id, developer_id, registered_name, promoter_name_raw, status, source_id, snapshot_as_of, registration_date, original_completion, proposed_completion, total_units)
         VALUES (?, ?, ?, ?, ?, 'ongoing', ?, '2026-11-14', '2023-01-10', '2028-06-30', '2028-06-30', 80)`,
        [q.rera, r.insertId, dev.insertId, q.name.toUpperCase(), SEED.dev.name, src.id],
      );
    }
    await c.query(
      "INSERT INTO rera_project_details (rera_id, street, locality, village, taluka, district, pincode) VALUES (?, 'BHOOMI PARK ROAD', 'MALAD WEST', 'Borivali', 'Borivali', 'Mumbai Suburban', '400095'), (?, 'Marve Road', 'Malvani', 'Malvani', 'Borivali', 'Mumbai Suburban', '400095')",
      [SEED.malad.rera, SEED.unpinned.rera],
    );
    return { maladId: ids.malad, unpinnedId: ids.unpinned };
  } finally {
    await c.end();
  }
}

/** Removes the seeded rows again, so specs that count projects (phase2/phase3) see only their own fixtures. */
export async function cleanupVantique(): Promise<void> {
  const c = await createConnection(E2E_DATABASE_URL);
  try {
    const all = [SEED.malad, SEED.n1, SEED.n2, SEED.thane, SEED.unpinned];
    const slugs = all.map((p) => p.slug);
    await c.query("DELETE FROM rera_project_details WHERE rera_id IN (?)", [all.map((p) => p.rera)]);
    await c.query("DELETE FROM rera_registrations WHERE rera_id IN (?)", [all.map((p) => p.rera)]);
    await c.query("DELETE FROM location_candidates WHERE project_id IN (SELECT id FROM projects WHERE slug IN (?))", [slugs]);
    await c.query("DELETE FROM project_locations WHERE project_id IN (SELECT id FROM projects WHERE slug IN (?))", [slugs]);
    await c.query("DELETE FROM field_provenance WHERE entity_type = 'project' AND entity_id IN (SELECT CAST(id AS CHAR) FROM projects WHERE slug IN (?))", [slugs]);
    await c.query("DELETE FROM projects WHERE slug IN (?)", [slugs]);
    await c.query("DELETE FROM developers WHERE slug = ?", [SEED.dev.slug]);
  } finally {
    await c.end();
  }
}
