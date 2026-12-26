/**
 * Enrichment flows against a real test database, with a FAKE network (no external requests):
 * site registry → crawl → fact_candidates → approve / reject rules.
 * Runs only with TEST_DATABASE_URL (database name must end with _test; it is recreated).
 */
import { resetTestDatabase } from "@/test/pg-test-db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const TEST_URL = process.env.TEST_DATABASE_URL;
const HEADER =
  "rera_id,project_name,promoter_name,project_type,status,district,taluka,pincode,registration_date,original_completion,proposed_completion,total_units,as_of";
// Real rows from the AskRera CSV (as_of 2026-11-14).
const ROWS = [
  "P51800028086,72 WEST,SHETH DEVELOPERS PRIVATE LIMITED,Residential / Group Housing,ongoing_extended,Mumbai Suburban,Andheri,400053,2021-01-31,2026-06-30,2027-02-28,101,2026-11-14",
  "P51700078831,ADITYA HEIGHTS,ASHAPURA DEVELOPERS,Residential / Group Housing,ongoing,Thane,Kalyan,421201,2025-01-13,2026-12-31,2027-04-30,24,2026-11-14",
];

// Fake official site. Pages and HTML are synthetic test fixtures.
const SITE = "https://www.sheth-example.test";
const ROUTES: Record<string, { type: string; body: string }> = {
  [`${SITE}/robots.txt`]: { type: "text/plain", body: "User-agent: *\nDisallow: /private/\n" },
  [`${SITE}/`]: { type: "text/html", body: `<a href="/projects/72-west">72 West</a><a href="/projects/listing">All</a><a href="/private/projects/x">x</a>` },
  [`${SITE}/projects/72-west`]: {
    type: "text/html",
    body: `<title>72 West | Andheri</title>
      <script type="application/ld+json">{"@type":"ApartmentComplex","name":"72 West","address":{"@type":"PostalAddress","streetAddress":"Plot 72, Veera Desai Road","addressLocality":"Andheri West, Mumbai","postalCode":"400053"},"geo":{"@type":"GeoCoordinates","latitude":19.1360,"longitude":72.8370}}</script>
      <h1>72 West</h1><table><tr><td>3 BHK</td><td>Carpet 1,050 sq ft</td><td>&#8377; 4.5 Cr</td></tr></table>
      <p>MahaRERA No. P51800028086</p>`,
  },
  [`${SITE}/projects/listing`]: { type: "text/html", body: "<p>P51800028086 P51700078831</p><p>2 BHK carpet 600 sq ft ₹ 1 Cr</p>" },
};

describe.skipIf(!TEST_URL)("enrichment (integration)", () => {
  let sites: typeof import("./sites");
  let crawl: typeof import("./crawl");
  let facts: typeof import("./facts");
  let db: typeof import("../db");
  let userId: number;
  let siteId: number;
  let projectId: number;

  beforeAll(async () => {
    await resetTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.AUTH_SECRET ??= "integration-test-secret-0123456789abcdef";
    const run = await import("../importer/run");
    const { importId } = await run.stageImport(Buffer.from([HEADER, ...ROWS].join("\n")), "fixture.csv", null);
    await run.publishImport(importId, null);
    db = await import("../db");
    const u = await db.execute("INSERT INTO users (email, role) VALUES ('editor@example.test', 'editor')");
    userId = u.insertId;
    const [p] = await db.query<{ project_id: number }>("SELECT project_id FROM rera_registrations WHERE rera_id = 'P51800028086'");
    projectId = Number(p.project_id);
    sites = await import("./sites");
    crawl = await import("./crawl");
    facts = await import("./facts");
  }, 180_000);

  afterAll(async () => {
    if (db) await db.pool().end();
  });

  it("refuses listing portals and requires evidence", async () => {
    await expect(sites.addSite({ url: "https://www.99acres.com/x", label: "X", evidence: "some evidence text" }, userId)).rejects.toThrow(/listing portal/);
    await expect(sites.addSite({ url: SITE, label: "Sheth", evidence: "short" }, userId)).rejects.toThrow(/evidence/);
  });

  it("adds an official site linked to a promoter by RERA ID", async () => {
    siteId = await sites.addSite({ url: SITE, label: "Sheth", evidence: "URL printed in the promoter's MahaRERA filing", developerRef: "P51800028086" }, userId);
    const [s] = (await sites.listSites()).filter((x) => x.id === siteId);
    expect(s.host).toBe("sheth-example.test");
    expect(s.entities.map((e) => e.legal_name)).toEqual(["SHETH DEVELOPERS PRIVATE LIMITED"]);
    await expect(sites.addSite({ url: `${SITE}/other`, label: "Dup", evidence: "duplicate host test" }, userId)).rejects.toThrow(/already registered/);
  });

  it("crawls with the fake network, matches by RERA ID and discards listing pages", async () => {
    let t = 0;
    const requested: string[] = [];
    const summary = await crawl.crawlSiteById(siteId, { actorId: userId }, {
      fetchImpl: async (url: string) => {
        requested.push(url);
        const r = ROUTES[url];
        return r ? new Response(r.body, { status: 200, headers: { "content-type": r.type } }) : new Response("nf", { status: 404, headers: { "content-type": "text/html" } });
      },
      sleep: async (ms) => { t += ms; },
      now: () => t,
    });
    expect(requested.some((u) => u.includes("/private/"))).toBe(false);
    expect(summary.pagesMatched).toBe(1);
    expect(summary.unmatched.map((u) => u.url)).toContain(`${SITE}/projects/listing`);
    const rows = await db.query<{ kind: string; project_id: number; match_method: string }>("SELECT kind, project_id, match_method FROM fact_candidates ORDER BY id");
    expect(rows.map((r) => r.kind).sort()).toEqual(["address", "configuration", "location", "rera_link"]);
    expect(rows.every((r) => Number(r.project_id) === projectId && r.match_method === "rera_id")).toBe(true);
    // Re-crawl de-duplicates.
    const again = await crawl.crawlSiteById(siteId, {}, { fetchImpl: async (url: string) => new Response(ROUTES[url]?.body ?? "", { status: ROUTES[url] ? 200 : 404, headers: { "content-type": ROUTES[url]?.type ?? "text/html" } }), sleep: async () => {}, now: () => 0 });
    expect(again.candidatesNew).toBe(0);
    const [job] = await db.query<{ n: number }>("SELECT COUNT(*) n FROM enrichment_jobs WHERE kind = 'developer_site' AND status = 'done'");
    expect(Number(job.n)).toBe(2);
  });

  const factId = async (kind: string) => Number((await db.query<{ id: number }>("SELECT id FROM fact_candidates WHERE kind = ? ORDER BY id LIMIT 1", [kind]))[0].id);

  it("approving an address sets projects.address with indicative provenance and audit", async () => {
    const id = await factId("address");
    await facts.approveFact(id, userId);
    const [p] = await db.query<{ address: string }>("SELECT address FROM projects WHERE id = ?", [projectId]);
    expect(p.address).toBe("Plot 72, Veera Desai Road, Andheri West, Mumbai, 400053");
    const [prov] = await db.query<{ confidence: string; source_ref: string }>(
      "SELECT confidence, source_ref FROM field_provenance WHERE entity_type='project' AND entity_id = ? AND field_name='address' AND is_current=1", [String(projectId)],
    );
    expect(prov).toMatchObject({ confidence: "indicative", source_ref: `${SITE}/projects/72-west` });
    const [a] = await db.query<{ n: number }>("SELECT COUNT(*) n FROM audit_log WHERE action = 'enrichment.approve_fact'");
    expect(Number(a.n)).toBe(1);
    await expect(facts.approveFact(id, userId)).rejects.toThrow(/already approved/);
  });

  it("never overwrites a verified address", async () => {
    await db.execute(
      "UPDATE field_provenance SET confidence = 'verified' WHERE entity_type='project' AND entity_id = ? AND field_name='address' AND is_current=1", [String(projectId)],
    );
    await db.execute(
      `INSERT INTO fact_candidates (project_id, site_id, kind, value_json, value_hash, evidence_snippet, source_url, retrieved_at, match_method)
       VALUES (?, ?, 'address', '{"address":"Somewhere else, Andheri, Mumbai"}', REPEAT('a', 64), 'x', ?, UTC_TIMESTAMP(), 'rera_id')`,
      [projectId, siteId, `${SITE}/projects/72-west`],
    );
    const id = Number((await db.query<{ id: number }>("SELECT id FROM fact_candidates WHERE value_hash = REPEAT('a', 64)"))[0].id);
    await expect(facts.approveFact(id, userId)).rejects.toThrow(/verified address/);
    const [p] = await db.query<{ address: string }>("SELECT address FROM projects WHERE id = ?", [projectId]);
    expect(p.address).toMatch(/^Plot 72/);
  });

  it("approving a configuration adds an indicative row and refreshes the price range", async () => {
    await facts.approveFact(await factId("configuration"), userId);
    const [c] = await db.query<{ label: string; carpet_sqft_min: number; price_min_inr: number; confidence: string; source_ref: string }>(
      "SELECT label, carpet_sqft_min, price_min_inr, confidence, source_ref FROM project_configurations WHERE project_id = ?", [projectId],
    );
    expect(c).toMatchObject({ label: "3 BHK", carpet_sqft_min: 1050, confidence: "indicative", source_ref: `${SITE}/projects/72-west` });
    expect(Number(c.price_min_inr)).toBe(45_000_000);
    const [p] = await db.query<{ price_min_inr: number; price_confidence: string }>("SELECT price_min_inr, price_confidence FROM projects WHERE id = ?", [projectId]);
    expect(Number(p.price_min_inr)).toBe(45_000_000);
    expect(p.price_confidence).toBe("indicative");
  });

  it("approving a location creates a location candidate and never touches projects.lat/lng", async () => {
    const res = await facts.approveFact(await factId("location"), userId);
    expect(res.message).toMatch(/Location review/);
    const [lc] = await db.query<{ method: string; status: string; source_ref: string }>("SELECT method, status, source_ref FROM location_candidates WHERE project_id = ?", [projectId]);
    expect(lc).toMatchObject({ method: "geocoder", status: "pending", source_ref: `${SITE}/projects/72-west` });
    const [p] = await db.query<{ lat: string | null; location_status: string }>("SELECT lat, location_status FROM projects WHERE id = ?", [projectId]);
    expect(p).toMatchObject({ lat: null, location_status: "pending" });
  });

  it("rejecting records the reviewer, note and audit entry", async () => {
    const id = await factId("rera_link");
    await facts.rejectFact(id, userId, "not the project page");
    const [f] = await db.query<{ status: string; reviewed_by: number; review_note: string }>("SELECT status, reviewed_by, review_note FROM fact_candidates WHERE id = ?", [id]);
    expect(f).toMatchObject({ status: "rejected", review_note: "not the project page" });
    expect(Number(f.reviewed_by)).toBe(userId);
    const [a] = await db.query<{ n: number }>("SELECT COUNT(*) n FROM audit_log WHERE action = 'enrichment.reject_fact' AND entity_id = ?", [String(id)]);
    expect(Number(a.n)).toBe(1);
    await expect(facts.rejectFact(id, userId)).rejects.toThrow(/already reviewed/);
  });
});
