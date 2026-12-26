/**
 * Agent G flows against a real test database with a FAKE network (no external requests):
 * approved site → logo → developers.logo_asset_id; approved fact page → project images (skip rules, phash dedupe,
 * primary elevation); editor review (approve display with note, reject, type, primary, delete) + audit.
 * Runs only with TEST_DATABASE_URL (database name must end with _test; it is recreated).
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { resetTestDatabase } from "@/test/pg-test-db";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const TEST_URL = process.env.TEST_DATABASE_URL;
const HEADER =
  "rera_id,project_name,promoter_name,project_type,status,district,taluka,pincode,registration_date,original_completion,proposed_completion,total_units,as_of";
const ROWS = [
  "P51800028086,72 WEST,SHETH DEVELOPERS PRIVATE LIMITED,Residential / Group Housing,ongoing_extended,Mumbai Suburban,Andheri,400053,2021-01-31,2026-06-30,2027-02-28,101,2026-11-14",
];
const SITE = "https://www.sheth-example.test";
const PAGE = `${SITE}/projects/72-west`;

type Route = { status?: number; type: string; body: string | Buffer };

/** A synthetic picture: gradient + block (different `seed` → a different picture). */
async function picture(seed: number, w = 1200, h = 800) {
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const inBlock = x > ((seed * 97) % (w / 2)) && x < ((seed * 97) % (w / 2)) + w / 3 && y > h / 4 && y < (h * 3) / 4;
      const v = inBlock ? 20 : Math.round(((seed % 2 ? x : w - x) / w) * 200) + 30;
      raw.fill(v, (y * w + x) * 3, (y * w + x) * 3 + 3);
    }
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 85 }).toBuffer();
}

describe.skipIf(!TEST_URL)("assets (integration)", () => {
  let db: typeof import("../db");
  let logos: typeof import("./run-logos");
  let images: typeof import("./run-images");
  let admin: typeof import("./admin");
  let userId: number;
  let siteId: number;
  let projectId: number;
  let developerId: number;
  const routes: Record<string, Route> = {};
  const requested: string[] = [];
  const deps = () => {
    let t = 0;
    return {
      fetchImpl: async (url: string) => {
        requested.push(url);
        const r = routes[url];
        return r ? new Response(typeof r.body === "string" ? r.body : new Uint8Array(r.body), { status: r.status ?? 200, headers: { "content-type": r.type } }) : new Response("nf", { status: 404, headers: { "content-type": "text/html" } });
      },
      sleep: async (ms: number) => {
        t += ms;
      },
      now: () => t,
    };
  };

  beforeAll(async () => {
    await resetTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.AUTH_SECRET ??= "integration-test-secret-0123456789abcdef";
    const run = await import("../importer/run");
    const { importId } = await run.stageImport(Buffer.from([HEADER, ...ROWS].join("\n")), "fixture.csv", null);
    await run.publishImport(importId, null);
    db = await import("../db");
    userId = (await db.execute("INSERT INTO users (email, role) VALUES ('editor@example.test', 'editor')")).insertId;
    const [r] = await db.query<{ project_id: number; developer_id: number }>("SELECT project_id, developer_id FROM rera_registrations WHERE rera_id = 'P51800028086'");
    projectId = Number(r.project_id);
    developerId = Number(r.developer_id);
    const sites = await import("../enrich/sites");
    siteId = await sites.addSite({ url: `${SITE}/`, label: "Sheth", evidence: "URL printed in the promoter's MahaRERA filing", developerRef: "P51800028086" }, userId);
    await db.execute(
      `INSERT INTO fact_candidates (project_id, site_id, kind, value_json, value_hash, evidence_snippet, source_url, retrieved_at, match_method, matched_rera_id, status)
       VALUES (?, ?, 'rera_link', '{"reraId":"P51800028086"}', REPEAT('a', 64), 'P51800028086', ?, UTC_TIMESTAMP(), 'rera_id', 'P51800028086', 'approved')`,
      [projectId, siteId, PAGE],
    );

    const elevation = await picture(1);
    const amenity = await picture(2);
    const logoSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 100"><rect x="10" y="20" width="140" height="60" fill="#0e7c86"/><circle cx="230" cy="50" r="35" fill="#0f1e3d"/></svg>`;
    Object.assign(routes, {
      [`${SITE}/robots.txt`]: { type: "text/plain", body: "User-agent: *\nDisallow: /private/\n" },
      [`${SITE}/`]: {
        type: "text/html",
        body: `<link rel="icon" sizes="32x32" href="/favicon-32.png"><header><img src="/img/sheth-logo.svg" alt="Sheth logo"></header><footer><img src="/img/hdfc-bank-logo.png" alt="logo"></footer>`,
      },
      [`${SITE}/img/sheth-logo.svg`]: { type: "image/svg+xml", body: logoSvg },
      [`${SITE}/favicon-32.png`]: { type: "image/png", body: await sharp({ create: { width: 32, height: 32, channels: 4, background: "#0e7c86" } }).png().toBuffer() },
      [PAGE]: {
        type: "text/html",
        body: `<h1>72 West</h1>
          <img src="/img/72west/elevation.jpg" alt="72 West elevation">
          <img src="/img/72west/elevation-hero-copy.webp" alt="72 West">
          <img src="/img/72west/clubhouse.jpg" alt="Clubhouse">
          <img src="/img/72west/happy-family.jpg" alt="Family at home">
          <img src="/img/72west/tiny-tower.jpg" alt="Tower">
          <img src="/private/plan.jpg" alt="Floor plan">
          <img src="https://imagecdn.99acres.com/72west.jpg" alt="Tower">`,
      },
      [`${SITE}/img/72west/elevation.jpg`]: { type: "image/jpeg", body: elevation },
      // Same picture, re-encoded and resized: must be recognised as a duplicate by perceptual hash.
      [`${SITE}/img/72west/elevation-hero-copy.webp`]: { type: "image/webp", body: await sharp(elevation).resize(900, 600).webp({ quality: 60 }).toBuffer() },
      [`${SITE}/img/72west/clubhouse.jpg`]: { type: "image/jpeg", body: amenity },
      [`${SITE}/img/72west/tiny-tower.jpg`]: { type: "image/jpeg", body: await picture(3, 200, 150) },
    });
    logos = await import("./run-logos");
    images = await import("./run-images");
    admin = await import("./admin");
  }, 240_000);

  afterAll(async () => {
    if (!db) return;
    const keys = await db.query<{ storage_key: string }>("SELECT storage_key FROM media_assets WHERE storage_key LIKE 'assets/%'");
    const { deleteFile } = await import("../storage");
    for (const k of keys) await deleteFile(k.storage_key);
    await db.pool().end();
  });

  it("stores the header SVG logo (rasterised), not displayed, and sets developers.logo_asset_id", async () => {
    const r = await logos.runLogoForSite(siteId, { actorId: userId }, deps());
    expect(r.status).toBe("done");
    expect(r.developers).toEqual([{ id: developerId, assigned: true, note: expect.any(String) }]);
    expect(requested.some((u) => u.includes("hdfc"))).toBe(false);
    const [m] = await db.query<Record<string, unknown>>("SELECT * FROM media_assets WHERE id = ?", [r.mediaId]);
    expect(m).toMatchObject({ kind: "logo", asset_type: "logo", rights: "official_builder", display_approved: 0, is_public: 0, mime: "image/png", review_status: "pending" });
    expect(m.source_url).toBe(`${SITE}/img/sheth-logo.svg`);
    expect(String(m.phash)).toMatch(/^[0-9a-f]{16}$/);
    expect(existsSync(path.join(process.cwd(), "public", "uploads", String(m.storage_key)))).toBe(true);
    const [d] = await db.query<{ logo_asset_id: number }>("SELECT logo_asset_id FROM developers WHERE id = ?", [developerId]);
    expect(Number(d.logo_asset_id)).toBe(r.mediaId);
    const [job] = await db.query<{ status: string; result_json: string }>("SELECT status, result_json FROM pipeline_jobs WHERE source = 'developer_site_logo' AND entity_id = ?", [String(developerId)]);
    expect(job.status).toBe("done");
    expect(JSON.parse(job.result_json).sources_checked.map((s: { source: string; status: string }) => `${s.source}:${s.status}`)).toEqual([
      "developer_site_logo:found", "builder_social_profile:not_found", "listing_portals:policy_excluded",
    ]);
    // A re-run reuses the same asset.
    const again = await logos.runLogoForSite(siteId, {}, deps());
    expect(again.mediaId).toBe(r.mediaId);
  });

  it("collects project images with skip rules, phash de-duplication and one primary elevation", async () => {
    const s = await images.runProjectImages({ actorId: userId }, deps());
    expect(s).toMatchObject({ pages: 1, pagesFetched: 1, projects: 1, stored: 2, duplicates: 1, primarySet: 1 });
    expect(s.skipped).toMatchObject({ skipped_people: 1, skipped_small: 1, skipped_robots: 1, policy_excluded: 1 });
    expect(requested.some((u) => u.includes("/private/") || u.includes("99acres"))).toBe(false);
    const rows = await db.query<{ asset_type: string; is_primary: number; rights: string; is_public: number }>(
      "SELECT m.asset_type, m.is_primary, m.rights, m.is_public FROM project_media pm JOIN media_assets m ON m.id = pm.media_id WHERE pm.project_id = ? ORDER BY m.id",
      [projectId],
    );
    expect(rows.map((r) => [r.asset_type, Number(r.is_primary)])).toEqual([["elevation", 1], ["amenity", 0]]);
    expect(rows.every((r) => r.rights === "official_builder" && Number(r.is_public) === 0)).toBe(true);
    const log = await db.query<{ decision: string; n: number }>("SELECT decision, COUNT(*) n FROM asset_fetch_log WHERE run_kind = 'project_images' GROUP BY decision");
    expect(Object.fromEntries(log.map((l) => [l.decision, Number(l.n)]))).toMatchObject({ stored: 2, duplicate: 1, skipped_people: 1, skipped_small: 1 });
    const again = await images.runProjectImages({}, deps());
    expect(again.stored).toBe(0);
  });

  it("editor review: approval needs rights + a note; reject clears the logo and blocks re-assignment; delete removes the file", async () => {
    const [el] = await db.query<{ id: number }>("SELECT id FROM media_assets WHERE asset_type = 'elevation'");
    const [am] = await db.query<{ id: number }>("SELECT id FROM media_assets WHERE asset_type = 'amenity'");
    const [logo] = await db.query<{ id: number; storage_key: string }>("SELECT id, storage_key FROM media_assets WHERE kind = 'logo'");
    await expect(admin.approveDisplay(Number(el.id), "ok", true, userId)).rejects.toThrow(/at least 10/);
    await expect(admin.approveDisplay(Number(el.id), "Builder emailed written permission on 2026-11-10", false, userId)).rejects.toThrow(/confirmation/);
    await admin.approveDisplay(Number(el.id), "Builder emailed written permission on 2026-11-10", true, userId);
    const [pub] = await db.query<{ is_public: number; review_status: string }>("SELECT is_public, review_status FROM media_assets WHERE id = ?", [el.id]);
    expect(pub).toMatchObject({ is_public: 1, review_status: "approved" });

    const portal = await db.execute("INSERT INTO media_assets (kind, asset_type, rights) VALUES ('image', 'elevation', 'third_party_reference_only')");
    await expect(admin.approveDisplay(portal.insertId, "Some permission note here", true, userId)).rejects.toThrow(/Only official/);

    await expect(admin.setPrimary(Number(am.id), userId)).rejects.toThrow(/Only an elevation/);
    await admin.setAssetType(Number(am.id), "elevation", userId);
    await admin.setPrimary(Number(am.id), userId);
    const prim = await db.query<{ id: number; is_primary: number }>("SELECT id, is_primary FROM media_assets WHERE id IN (?, ?) ORDER BY id", [el.id, am.id]);
    expect(prim.map((p) => Number(p.is_primary))).toEqual([0, 1]);

    await admin.rejectAsset(Number(logo.id), "Not the brand mark", userId);
    const [d] = await db.query<{ logo_asset_id: number | null }>("SELECT logo_asset_id FROM developers WHERE id = ?", [developerId]);
    expect(d.logo_asset_id).toBeNull();
    const rerun = await logos.runLogoForSite(siteId, {}, deps());
    expect(rerun.developers[0]).toMatchObject({ assigned: false });

    await admin.deleteAsset(Number(logo.id), userId);
    expect(existsSync(path.join(process.cwd(), "public", "uploads", logo.storage_key))).toBe(false);
    const actions = await db.query<{ action: string }>("SELECT DISTINCT action FROM audit_log WHERE action LIKE 'asset%' ORDER BY action");
    expect(actions.map((a) => a.action)).toEqual(
      expect.arrayContaining(["asset.approve_display", "asset.delete", "asset.reject", "asset.set_primary", "asset.set_type", "assets.logo_run", "assets.project_images_run"]),
    );
  });
});
