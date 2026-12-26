/**
 * Re-check applied Mumbai Property Exchange pins against the PIN code's other located projects. A pin more than
 * FAR_KM away is removed (project back to "no location"), its candidate rejected, with an audit entry.
 *
 *   npm run mpe:pin-recheck -- --dry-run
 *   npm run mpe:pin-recheck
 */
import { pool, query } from "../src/lib/db";
import { clearLocation } from "../src/lib/locations";
import { FAR_KM, farFromPincode } from "../src/lib/market/listing-extra";

async function main() {
  const dry = process.argv.includes("--dry-run");
  const [actor] = await query<{ id: number }>("SELECT id FROM users WHERE role = 'admin' AND is_active = 1 ORDER BY id LIMIT 1");
  if (!actor) throw new Error("No active admin user to record as the reviewer.");
  const rows = await query<{ cid: number; pid: number; name: string; pincode: string | null; lat: number; lng: number }>(
    `SELECT c.id cid, p.id pid, p.name, p.pincode, p.lat, p.lng FROM location_candidates c JOIN projects p ON p.id = c.project_id
      WHERE c.method = 'portal_listing' AND c.status = 'approved' AND p.location_source_id = (SELECT id FROM sources WHERE code = 'portal_mpe')`,
  );
  let removed = 0, unchecked = 0;
  for (const r of rows) {
    const km = r.pincode ? await farFromPincode(Number(r.lat), Number(r.lng), r.pincode) : null;
    if (km == null) unchecked++;
    if (km == null || km <= FAR_KM) continue;
    console.log(`  ${km.toFixed(1)} km  #${r.pid} ${r.name} (${r.pincode})`);
    removed++;
    if (dry) continue;
    const reason = `MPE pin ${km.toFixed(1)} km from other projects in PIN ${r.pincode} (limit ${FAR_KM} km)`;
    await clearLocation(Number(r.pid), reason, Number(actor.id));
    await pool().query("UPDATE location_candidates SET status = 'rejected', reviewed_by = ?, reviewed_at = UTC_TIMESTAMP() WHERE id = ?", [actor.id, r.cid]);
  }
  console.log(`${rows.length} MPE pin(s) checked; ${removed} ${dry ? "would be " : ""}removed; ${unchecked} without enough neighbours to check.`);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
