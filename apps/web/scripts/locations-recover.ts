/**
 * Finds locations for projects that have none, and repairs pins that cannot be right, from the owner-supplied MahaRERA export
 * and OpenStreetMap (local files only, no network).
 *
 *   npm run locations:recover                 dry run: counts per method and the bad pins found
 *   npm run locations:recover -- --publish    apply (audited; "verified" pins and pins outside the bad list are never touched)
 *   npm run locations:recover -- --area       also place the rest at the middle of their locality or PIN code (stored accuracy 1.5 km or more, by PIN code)
 *
 * Methods, best first. Errors were measured on 4,100+ projects whose filed geotag is known to be good (2026-12-30):
 *   reading   geotag typed as degrees-minutes-seconds with misplaced dots, or swapped; must land near the PIN code
 *   filed     filed geotag near its own PIN code, shared by at most 4 promoters; or far from the PIN code but at the named village
 *   sibling   another registration of the same project / same plot, already located         (half within 13–31 m, 92–96% within 500 m)
 *   nearby    same promoter, same village and PIN code, all located within 500 m           (half within 88 m, 81% within 500 m)
 *   street    street named in the address, short enough to be useful                       (half within ~220–430 m)
 * Accuracy is stored, and anything over 250 m is shown as "Location approximate (± …)".
 * Needs: scripts/geo-reference-extract.ts output; projects/extracted_data/details.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import type pg from "pg";
import { pool } from "../src/lib/db";
import { distanceM, nameKey } from "../src/lib/geo/osm-match";
import { OSM_REFERENCE_FILE } from "../src/lib/geoverify/paths";
import { AddressIndex, key, Land, readings, usefulDecimals, type NamedPoint, type Pt } from "../src/lib/geoverify/recover";
import { centres, type Centre } from "../src/lib/importer/maharera-details";
import { AREA_PIN_M, isAreaPin } from "../src/lib/area-pin";

const publish = process.argv.includes("--publish"), area = process.argv.includes("--area");
const DIR = path.resolve("../../projects/extracted_data/details");
const SEA_M = 100;

/** Set by hand, with the evidence. */
const MANUAL: Record<string, Pt & { acc: number; note: string }> = {
  P51800078261: { lat: 19.1856, lng: 72.8448, acc: 300, note: "Filed geotag is 19.000000, 72.000000. Address: Turel Pakhadi Road, Zakeria Lane, Malad West. Placed between P51800077755 (Turel Pakhadi Road, filed geotag 19.186139, 72.844901) and OSM Kishan Zakerai Road (19.185127, 72.844745)." },
  P51800079275: { lat: 19.129733, lng: 72.840927, acc: 300, note: "Filed geotag is in the sea. Address: Ceasar Road, Andheri West. Placed at P51800079912, also on Caesar Road." },
  P51800049811: { lat: 19.1378, lng: 72.8092, acc: 750, note: "Filed geotag is in the sea. Address: Yari Road, Versova. Placed at the middle of Yari Road (OSM)." },
  PC1170002501460: { lat: 19.037034, lng: 72.844348, acc: 300, note: "Filed geotag is in the sea. Address: Senapati Bapat Road, Mahim, Bhagoji Kir Marg to the north. Placed where the two meet (OSM Bhagoji Balooji Keer Marg)." },
};

/** Far from the registered PIN code, but the pin is right and the registered PIN code is not (checked 2026-12-30). */
const KEEP = new Set(["P51800000271" /* Runwal Greens, Mulund link road */, "P51800024845" /* The Gateway, Goregaon-Mulund link road */, "P52000000260", "P52000000267" /* Mellona and Hermes, Hiranandani Fortune City, Bhokarpada */, "P52000006638" /* Bhimashankar Hills, Tadwadi, Karjat */]);

type Row = { id: string; rera_id: string; promoter: string; name: string; pincode: string | null; status: string; lat: string | null; lng: string | null; src: string | null; acc: number | null };
type Addr = Record<string, string | number | null>;
type Item = { r: Row; lat: string; lng: string; a: Addr; filed: Pt | null };
type Found = Pt & { method: string; acc: number; score: number; note: string };
const s = (v: unknown) => (typeof v === "string" ? v : null);
const inc = (o: Record<string, number>, k: string) => { o[k] = (o[k] ?? 0) + 1; };
const push = <T,>(m: Map<string, T[]>, k: string, v: T) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]); };

async function main() {
  const ref = JSON.parse(readFileSync(OSM_REFERENCE_FILE, "utf8"));
  const land = new Land(ref.coast);
  const { rows } = await pool().pg.query<Row>(
    `SELECT p.id, r.rera_id, r.promoter_name_raw promoter, p.name, p.pincode, p.location_status status, p.lat, p.lng, p.location_source_id src, p.location_accuracy_m acc
       FROM rera_registrations r JOIN projects p ON p.id = r.project_id ORDER BY r.rera_id`);
  const have = new Set(readdirSync(DIR));
  const items: Item[] = rows.map((r) => {
    let g: Addr = {}, a: Addr = {};
    if (have.has(`${r.rera_id}.json.gz`)) {
      const j = JSON.parse(gunzipSync(readFileSync(path.join(DIR, `${r.rera_id}.json.gz`))).toString("utf8"));
      g = (Array.isArray(j.geoTagging) ? j.geoTagging[0] : j.geoTagging) ?? {};
      a = (Array.isArray(j.landAddressDetails) ? j.landAddressDetails[0] : j.landAddressDetails) ?? {};
    }
    const first = readings(g.latitude, g.longitude)[0];
    return { r, lat: String(g.latitude ?? ""), lng: String(g.longitude ?? ""), a, filed: first?.how === "as filed" ? first : null };
  });

  // Who else uses the same filed point (~11 m)?
  const cell = (p: Pt) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`;
  const cellPins = new Map<string, Set<string>>(), cellProms = new Map<string, Set<string>>();
  for (const x of items) if (x.filed) {
    const c = cell(x.filed);
    (cellPins.get(c) ?? cellPins.set(c, new Set()).get(c)!).add(String(x.r.pincode));
    (cellProms.get(c) ?? cellProms.set(c, new Set()).get(c)!).add(promoterKey(x.r.promoter));
  }
  const proms = (p: Pt) => cellProms.get(cell(p))?.size ?? 0;
  const dec = (x: Item) => Math.min(usefulDecimals(x.lat), usefulDecimals(x.lng));
  const good = items.filter((x) => x.filed && dec(x) >= 4 && proms(x.filed) < 5 && cellPins.get(cell(x.filed))!.size === 1);
  const pinC = centres(good.map((x) => ({ ...x.filed!, key: x.r.pincode })));
  const dists = new Map<string, number[]>();
  for (const x of good) { const c = pinC.get(String(x.r.pincode)); if (c) push(dists, String(x.r.pincode), distanceM(x.filed!.lat, x.filed!.lng, c.lat, c.lng)); }
  // How far a PIN code reaches: 1.3 × the distance that covers 80% of its good geotags, between 3 and 8 km.
  const reach = (pin: string) => { const d = dists.get(pin)?.sort((a, b) => a - b); return Math.max(3000, Math.min(8000, (d ? d[Math.floor(d.length * 0.8)] : 3000) * 1.3)); };
  const centreOf = (x: Item): Centre | null => { const c = pinC.get(String(x.r.pincode)); return c && c.n >= 3 ? c : null; };
  const toPin = (x: Item, p: Pt) => { const c = centreOf(x); return c ? distanceM(p.lat, p.lng, c.lat, c.lng) : null; };
  const ok = (p: Pt) => land.seaM(p) <= SEA_M;

  // Named villages / localities of the whole region.
  const places = new Map<string, NamedPoint[]>();
  for (const p of ref.places as NamedPoint[]) for (const n of p.names) if (key(n).length >= 4) push(places, key(n), p);
  const atNamedPlace = (x: Item, p: Pt) => [s(x.a.villageName), s(x.a.locality), s(x.a.street)].some((v) => v && (places.get(key(v)) ?? []).some((q) => distanceM(p.lat, p.lng, q.lat, q.lng) <= 2000));

  /* ---- pins that cannot be right */
  const badPins = new Map<string, string>();
  const kept = items.filter((x) => KEEP.has(x.r.rera_id) && x.r.lat != null).map((x) => ({ lat: Number(x.r.lat), lng: Number(x.r.lng) }));
  for (const x of items) {
    if (x.r.status !== "geocoded" || isAreaPin(x.r.acc) || x.r.lat == null || KEEP.has(x.r.rera_id)) continue;
    const p = { lat: Number(x.r.lat), lng: Number(x.r.lng) };
    const sea = land.seaM(p), d = toPin(x, p);
    if (sea > SEA_M) badPins.set(x.r.id, `${Math.round(sea)} m into the sea`);
    else if (Math.min(usefulDecimals(p.lat), usefulDecimals(p.lng)) < 2) badPins.set(x.r.id, "rounded to whole or tenths of a degree");
    else if (d != null && d > Math.max(10_000, reach(String(x.r.pincode)) * 1.5) && !atNamedPlace(x, p) && !kept.some((k) => distanceM(k.lat, k.lng, p.lat, p.lng) < 1000)) badPins.set(x.r.id, `${(d / 1000).toFixed(0)} km from its PIN code`);
  }

  /* ---- located registrations, for siblings */
  const located = items.filter((x) => x.r.lat != null && !badPins.has(x.r.id) && Number(x.r.acc ?? 150) <= 300).map((x) => ({ x, p: { lat: Number(x.r.lat), lng: Number(x.r.lng) } }));
  const plot = (x: Item) => String(x.a.addressLine ?? "").toUpperCase().replace(/[^0-9A-Z/]/g, "");
  const KEYS: { name: string; acc: number; score: number; of: (x: Item) => string | null }[] = [
    { name: "sibling", acc: 150, score: 0.85, of: (x) => { const k = nameKey(x.r.name); return k.length >= 5 ? `${k}|${promoterKey(x.r.promoter)}|${x.r.pincode}` : null; } },
    { name: "sibling", acc: 150, score: 0.85, of: (x) => { const k = plot(x); return k.length >= 2 && /\d/.test(k) ? `${k}|${promoterKey(x.r.promoter)}|${x.r.pincode}` : null; } },
    { name: "sibling", acc: 200, score: 0.8, of: (x) => { const k = plot(x); return k.length >= 5 && /\d/.test(k) && x.a.villageId ? `${k}|${x.a.villageId}|${x.r.pincode}` : null; } },
    { name: "sibling", acc: 300, score: 0.78, of: (x) => { const k = nameKey(x.r.name); return k.length >= 8 ? `${k}|${x.r.pincode}` : null; } },
    { name: "nearby", acc: 500, score: 0.72, of: (x) => (x.a.villageId ? `${promoterKey(x.r.promoter)}|${x.a.villageId}|${x.r.pincode}` : null) },
  ];
  const sib = KEYS.map((k) => { const m = new Map<string, (typeof located)[number][]>(); for (const l of located) { const v = k.of(l.x); if (v) push(m, v, l); } return m; });
  const indexes = new Map<string, AddressIndex>();
  const indexOf = (x: Item) => { const c = centreOf(x), pin = String(x.r.pincode); if (!c) return null; return indexes.get(pin) ?? indexes.set(pin, new AddressIndex(c, reach(pin), ref)).get(pin)!; };

  const nearestGood = (pin: string, p: Pt): Pt | null => good.filter((g) => String(g.r.pincode) === pin && ok(g.filed!)).map((g) => g.filed!).sort((a, b) => distanceM(a.lat, a.lng, p.lat, p.lng) - distanceM(b.lat, b.lng, p.lat, p.lng))[0] ?? null;

  const find = (x: Item): Found | null => {
    const m = MANUAL[x.r.rera_id];
    if (m) return { lat: m.lat, lng: m.lng, method: "manual", acc: m.acc, score: 0.8, note: m.note };
    const pin = String(x.r.pincode), max = reach(pin), f = x.filed;
    const fd = f ? toPin(x, f) : null;
    if (f && ok(f)) {
      const n = proms(f), d = dec(x);
      const acc = n >= 5 || d < 2 ? null : Math.max(n >= 3 ? 750 : cellPins.get(cell(f))!.size > 1 || n === 2 ? 300 : 150, d === 2 ? 1000 : d === 3 ? 300 : 0);
      if (acc && fd != null && fd <= Math.min(4000, max)) return { ...f, method: "filed", acc, score: 0.75, note: `filed geotag, ${Math.round(fd)} m from the middle of ${pin}${n > 1 ? `, shared by ${n} promoters` : ""}` };
      if (acc && d >= 4 && n <= 2 && atNamedPlace(x, f)) return { ...f, method: "filed", acc: Math.max(acc, 300), score: 0.72, note: `filed geotag at the named village${fd == null ? "" : `; ${(fd / 1000).toFixed(1)} km from the middle of ${pin}`}` };
    }
    if (!f || fd == null || fd > max || !ok(f)) {
      const alt = readings(x.lat, x.lng).filter((r) => r.how !== "as filed" && r.how !== "dm" && ok(r)).map((r) => ({ ...r, d: toPin(x, r) ?? Infinity })).filter((r) => r.d <= (r.how === "dms" ? Math.max(5000, max) : Math.min(4000, max)));
      const r = alt.find((q) => q.how === "dms") ?? alt[0];
      if (r && dec(x) >= 4) return { lat: r.lat, lng: r.lng, method: "reading", acc: 150, score: 0.8, note: `"${x.lat}, ${x.lng}" read as ${r.how === "dms" ? "degrees, minutes, seconds" : "longitude, latitude"}; ${Math.round(r.d)} m from the middle of ${pin}` };
    }
    for (const [i, k] of KEYS.entries()) {
      const v = k.of(x), l = v ? sib[i].get(v)?.filter((q) => q.x !== x) : undefined;
      if (!l?.length) continue;
      const mid = centres(l.map((q) => ({ ...q.p, key: "k" }))).get("k")!;
      if (Math.max(...l.map((q) => distanceM(q.p.lat, q.p.lng, mid.lat, mid.lng))) > 500) continue;
      const near = l.reduce((a, b) => (distanceM(b.p.lat, b.p.lng, mid.lat, mid.lng) < distanceM(a.p.lat, a.p.lng, mid.lat, mid.lng) ? b : a));
      return { ...near.p, method: k.name, acc: k.acc, score: k.score, note: `same ${k.name === "nearby" ? "promoter and village" : i === 0 || i === 3 ? "project name" : "plot"} as ${near.x.r.rera_id}` };
    }
    const hits = indexOf(x)?.hits({ site: [s(x.a.street), s(x.a.locality), s(x.a.addressLine), s(x.a.villageName)], boundaries: ["East", "West", "North", "South"].map((d) => s(x.a[`boundaries${d}`])) }) ?? [];
    const loc = hits.filter((h) => h.by === "locality"), st = hits.filter((h) => h.by === "street" && h.spreadM < 1000).sort((a, b) => a.spreadM - b.spreadM);
    const best = st.find((h) => h.spreadM < 500) ?? st.find((h) => loc.some((l) => distanceM(h.lat, h.lng, l.lat, l.lng) <= 1000));
    if (best && ok(best)) return { lat: best.lat, lng: best.lng, method: "street", acc: loc.some((l) => distanceM(best.lat, best.lng, l.lat, l.lng) <= 1000) ? 500 : 1000, score: 0.71, note: `street in the address: ${best.name}` };
    if (area) {
      // The middle of a compact PIN code beats the locality (within 2 km: 92% against 86%); in a wide one it is the other way round (52% against 60%).
      const wide = max > 5000, l = wide ? loc[0] : undefined, c = centreOf(x) ?? pinC.get(pin) ?? null;
      const p = l ?? c;
      if (p) {
        const at = ok(p) ? p : nearestGood(pin, p); // a coastal PIN code can have its middle in the water
        const d = dists.get(pin)?.sort((a, b) => a - b), far = l ? 4500 : (d?.length ?? 0) >= 3 ? d![Math.floor(d!.length * 0.8)] : 3000;
        if (at) return { lat: Math.round(at.lat * 1e6) / 1e6, lng: Math.round(at.lng * 1e6) / 1e6, method: "area", acc: Math.min(8000, Math.max(AREA_PIN_M, Math.ceil(far / 500) * 500)), score: 0.7, note: l ? `middle of ${l.name}` : `middle of PIN code ${pin}` };
      }
    }
    return null;
  };

  // A project with several registrations: one with real evidence goes before one that only has an area.
  const memo = new Map<Item, Found | null>();
  const findOnce = (x: Item) => { if (!memo.has(x)) memo.set(x, find(x)); return memo.get(x)!; };
  const isAreaOnly = (x: Item) => x.r.status !== "verified" && (x.r.lat == null || isAreaPin(x.r.acc) || badPins.has(x.r.id)) && findOnce(x)?.method === "area";
  const found: (Found & { x: Item })[] = [], n: Record<string, number> = {}, fixed: string[] = [];
  const cleared: Item[] = [], done = new Set<string>();
  items.sort((a, b) => Number(isAreaOnly(a)) - Number(isAreaOnly(b)));
  for (const x of items) {
    const bad = badPins.get(x.r.id);
    const only = x.r.status === "geocoded" && isAreaPin(x.r.acc); // already an area pin: replaced only by something better
    if ((x.r.status !== "pending" && !bad && !only) || done.has(x.r.id)) continue;
    const f = findOnce(x);
    if (only && (!f || f.method === "area")) continue;
    if (f && x.r.lat != null && distanceM(f.lat, f.lng, Number(x.r.lat), Number(x.r.lng)) < 1) continue; // already there
    if (f) { done.add(x.r.id); found.push({ ...f, x }); inc(n, `${f.method}${f.acc > 250 ? " (approximate)" : ""}`); }
    else if (bad) cleared.push(x);
    if (bad) fixed.push(`${x.r.rera_id} ${x.r.name}: ${bad} → ${f ? `${f.lat}, ${f.lng} ±${f.acc} m (${f.note.slice(0, 110)})` : "no safe location, back to pending"}`);
  }
  const was = new Set(items.filter((x) => x.r.lat != null).map((x) => x.r.id)).size, total = new Set(items.map((x) => x.r.id)).size;
  console.log(`bad pins: ${badPins.size}\n  ${fixed.join("\n  ")}`);
  console.log(`\nfound: ${found.length}`, n);
  console.log(`located now ${was} of ${total}; after ${was + found.filter((f) => f.x.r.lat == null).length - cleared.length}`);
  const areas = found.filter((f) => f.method === "area"), tiers: Record<string, number> = {};
  for (const f of areas) inc(tiers, `±${f.acc / 1000} km`);
  if (areas.length) console.log("area pins:", areas.length, "on", new Set(areas.map((f) => cell(f))).size, "points", tiers);
  for (const m of ["reading", "filed", "sibling", "nearby", "street"]) { const l = found.filter((f) => f.method === m); for (let i = 0; i < 3 && l.length; i++) { const f = l[Math.floor(((i + 0.5) * l.length) / 3)]; console.log(`  e.g. ${m}: ${f.x.r.rera_id} ${f.x.r.name} ${f.lat},${f.lng} | ${f.note}`); } }
  if (!publish) { console.log("Dry run: nothing was changed."); return; }

  const conn: pg.PoolClient = await pool().pg.connect();
  try {
    await conn.query("BEGIN");
    const { rows: [src] } = await conn.query("SELECT id, name FROM sources WHERE code = 'maharera_export'");
    const { rows: [osm] } = await conn.query("SELECT id, name FROM sources WHERE code = 'osm'");
    const { rows: [actor] } = await conn.query("SELECT id FROM users WHERE role = 'admin' AND is_active = 1 ORDER BY id LIMIT 1");
    const all = found.map((f) => {
      const o = f.method === "street" || (f.method === "area" && !f.note.includes("PIN code")) ? osm : src;
      return { project_id: f.x.r.id, lat: f.lat, lng: f.lng, acc: f.acc, score: f.score, method: f.method, source_id: o.id, source_name: o.name, ref: `recover:${f.method}:${f.x.r.rera_id}`, note: f.note, was: badPins.get(f.x.r.id) ?? null, old_lat: f.x.r.lat, old_lng: f.x.r.lng };
    });
    const REC = "jsonb_to_recordset($1::jsonb) AS x(project_id bigint, lat numeric, lng numeric, acc int, score numeric, method text, source_id bigint, source_name text, ref text, note text, was text, old_lat numeric, old_lng numeric)";
    const ids = [...all.map((a) => a.project_id), ...cleared.map((x) => x.r.id)];
    await conn.query("UPDATE field_provenance SET is_current = 0 WHERE entity_type = 'project' AND field_name = 'location' AND is_current = 1 AND entity_id = ANY($1)", [ids]);
    await conn.query("UPDATE location_candidates SET status = 'rejected' WHERE status = 'approved' AND project_id = ANY($1::bigint[])", [[...badPins.keys()]]);
    await conn.query("UPDATE location_candidates SET status = 'superseded' WHERE status = 'pending' AND project_id = ANY($1::bigint[])", [all.filter((a) => a.method !== "area").map((a) => a.project_id)]);
    for (let i = 0; i < all.length; i += 1000) {
      const js = [JSON.stringify(all.slice(i, i + 1000))];
      await conn.query(`UPDATE projects p SET lat = x.lat, lng = x.lng, location_status = 'geocoded', location_source_id = x.source_id, location_accuracy_m = x.acc FROM ${REC} WHERE p.id = x.project_id AND p.location_status <> 'verified'`, js);
      await conn.query(`INSERT INTO project_locations (project_id, lng, lat) SELECT x.project_id, x.lng, x.lat FROM ${REC} ON CONFLICT (project_id) DO UPDATE SET lng = EXCLUDED.lng, lat = EXCLUDED.lat`, js);
      await conn.query(
        `INSERT INTO field_provenance (entity_type, entity_id, field_name, value_json, source_id, source_name, source_ref, retrieved_at, verified_by, confidence)
         SELECT 'project', x.project_id::text, 'location', jsonb_build_object('lat', x.lat, 'lng', x.lng, 'accuracyM', x.acc, 'note', x.note)::text, x.source_id, x.source_name, x.ref, utc_timestamp(), $2, 'indicative' FROM ${REC}`, [...js, actor.id]);
      await conn.query(
        `INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json)
         SELECT $2, 'location.recover', 'project', x.project_id::text, jsonb_strip_nulls(jsonb_build_object('lat', x.lat, 'lng', x.lng, 'accuracyM', x.acc, 'method', x.method, 'note', x.note, 'replaced', x.was, 'oldLat', x.old_lat, 'oldLng', x.old_lng))::text FROM ${REC}`, [...js, actor.id]);
    }
    if (cleared.length) {
      const c = cleared.map((x) => x.r.id);
      await conn.query("UPDATE projects SET lat = NULL, lng = NULL, location_status = 'pending', location_source_id = NULL, location_accuracy_m = NULL WHERE id = ANY($1::bigint[])", [c]);
      await conn.query("DELETE FROM project_locations WHERE project_id = ANY($1::bigint[])", [c]);
      for (const x of cleared) await conn.query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES ($1, 'location.clear', 'project', $2, $3)", [actor.id, x.r.id, JSON.stringify({ reason: badPins.get(x.r.id), oldLat: x.r.lat, oldLng: x.r.lng })]);
    }
    await conn.query("COMMIT");
    console.log(`applied ${all.length}, cleared ${cleared.length}`);
  } catch (e) {
    await conn.query("ROLLBACK");
    throw e;
  } finally {
    conn.release();
  }
}

function promoterKey(v: string | null): string {
  return String(v ?? "").toLowerCase().replace(/[^a-z]/g, "").slice(0, 14);
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => pool().end());
