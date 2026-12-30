import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createConnection, type RowDataPacket } from "../src/lib/pg-compat";
import { DEV_LOG, E2E_ADMIN_EMAIL, E2E_DATABASE_URL } from "../playwright.config";
import { signIn } from "./helpers";

// Uses the 6 real AskRera fixture rows imported by phase2-admin.spec.ts (desktop project, runs first); beforeAll
// imports them itself when this spec runs alone.
test.describe.configure({ mode: "serial" });

const P72 = "72-west-p51800028086";
const PADITYA = "aditya-heights-p51700078831";

async function db<T = RowDataPacket[]>(sql: string, params: unknown[] = []): Promise<T> {
  const c = await createConnection(E2E_DATABASE_URL);
  try {
    const [rows] = await c.query(sql, params);
    return rows as T;
  } finally {
    await c.end();
  }
}

// Stand on its own when run without phase2-admin.spec.ts: import the same AskRera fixture if it is missing.
test.beforeAll(async ({ browser }) => {
  const [{ n }] = await db<Array<{ n: number }>>("SELECT COUNT(*) n FROM projects WHERE slug = ?", [PADITYA]);
  if (Number(n) > 0) return;
  test.setTimeout(180_000);
  const page = await browser.newPage();
  try {
    await signIn(page, E2E_ADMIN_EMAIL);
    await page.goto("/admin/imports");
    await page.getByLabel(/registry csv/i).setInputFiles(path.join(__dirname, "fixtures", "askrera-sample.csv"));
    await page.getByRole("button", { name: /upload & dry run/i }).click();
    await expect(page).toHaveURL(/\/admin\/imports\/\d+$/);
    await page.getByRole("button", { name: /publish import/i }).click();
    await expect(page.getByRole("table", { name: "Publish result" })).toBeVisible({ timeout: 30_000 });
  } finally {
    await page.close();
  }
});

test("explore: filters drive URL + list, search suggests projects", async ({ page }) => {
  await page.goto("/");
  const results = page.getByRole("complementary", { name: "Results" });
  await expect(results.getByText(/projects$/).first()).toBeVisible();
  await page.getByRole("complementary", { name: "Filters" }).getByLabel("District", { exact: true }).selectOption("thane");
  await expect(page).toHaveURL(/district=thane/);
  await expect(results.locator(`[data-project-card="${PADITYA}"]`)).toBeVisible();
  await expect(results.locator(`[data-project-card="${P72}"]`)).toHaveCount(0);

  await page.getByRole("combobox", { name: /search projects/i }).fill("aditya");
  await page.getByRole("option", { name: /Aditya Heights/i }).first().click();
  await expect(page).toHaveURL(new RegExp(`/projects/${PADITYA}$`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Aditya Heights");
});

test("project page shows sourced facts and honest gaps", async ({ page }) => {
  await page.goto(`/projects/${P72}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("72 West");
  // Anonymous visitors see the hero's location status; the address module itself is team-only (plan F1).
  await expect(page.locator("main > header").getByText("Location pending", { exact: true })).toBeVisible();
  await expect(page.getByText(/extended by 8 months/)).toBeVisible();
  // The root layout also emits Organization/WebSite JSON-LD; the project block is the array starting with Residence.
  const blocks = (await page.locator('script[type="application/ld+json"]').allTextContents()).map((b) => JSON.parse(b));
  const project = blocks.find((b) => Array.isArray(b) && b[0]?.["@type"] === "Residence");
  expect(project?.[0]).toMatchObject({ "@type": "Residence", name: "72 West" });
});

test("enquiry is stored, emailed (dev console) and visible to admin", async ({ page }) => {
  await page.goto(`/projects/${P72}?utm_source=e2e&utm_campaign=test`);
  const form = page.getByRole("form", { name: "Enquiry form" });
  await form.getByLabel(/^Name/).fill("E2E Buyer");
  await form.getByLabel(/Mobile/).fill("98200 12345");
  await form.getByRole("button", { name: /send enquiry/i }).click();
  await expect(form.getByText(/agree to be contacted/i)).toBeVisible(); // consent required
  await expect(form.getByText(/Please check the highlighted fields/)).toBeVisible(); // also shown as a toast
  await form.getByLabel(/I agree to be contacted/).check();
  await form.getByRole("button", { name: /send enquiry/i }).click();
  await expect(page.getByText(/Thank you, your enquiry is received/)).toBeVisible();

  const [row] = await db<Array<{ id: number; phone: string; utm_json: string; notified_at: string | null }>>(
    "SELECT id, phone, utm_json, notified_at FROM enquiries WHERE name = 'E2E Buyer' ORDER BY id DESC LIMIT 1",
  );
  expect(row.phone).toBe("+919820012345");
  expect(JSON.parse(row.utm_json)).toMatchObject({ utm_source: "e2e", utm_campaign: "test" });
  expect(row.notified_at).not.toBeNull();
  expect(readFileSync(DEV_LOG, "utf8")).toMatch(new RegExp(`To: vantiqueproperties@gmail.com\\s+Subject: Enquiry #${row.id}: 72 West`));

  // The enquiry is a CRM lead (stage new_lead) linked to a buyer.
  const [lead] = await db<Array<{ stage: string; buyer_id: number | null; lead_source: string }>>(
    "SELECT stage, buyer_id, lead_source FROM enquiries WHERE id = ?", [row.id],
  );
  expect(lead).toMatchObject({ stage: "new_lead", lead_source: "website" });
  expect(lead.buyer_id).not.toBeNull();

  await signIn(page, E2E_ADMIN_EMAIL);
  // The old enquiries URL is an alias of the leads list.
  await page.goto("/admin/enquiries");
  await expect(page).toHaveURL(/\/admin\/leads$/);
  const listRow = page.locator(`[data-lead-row="${row.id}"]`);
  await expect(listRow).toContainText("E2E Buyer");
  await listRow.getByRole("link", { name: "E2E Buyer" }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/leads/${row.id}$`));
  await page.getByLabel(`Stage of lead ${row.id}`).selectOption("contacted");
  await page.getByRole("form", { name: "Move lead" }).getByRole("button", { name: "Move" }).click();
  await expect(page.getByRole("form", { name: "Move lead" }).getByRole("status")).toContainText("Moved to Contacted");
  await page.getByLabel(`Note for lead ${row.id}`).fill("Called, wants 2 BHK");
  await page.getByRole("form", { name: "Update lead" }).getByRole("button", { name: "Update" }).click();
  await expect(page.locator("[data-timeline]")).toContainText("Called, wants 2 BHK");
  const [after] = await db<Array<{ stage: string; status: string }>>("SELECT stage, status FROM enquiries WHERE id = ?", [row.id]);
  expect(after).toEqual({ stage: "contacted", status: "contacted" });
});

test("compare up to 4 projects via the tray", async ({ page }) => {
  await page.goto("/?status=active,completed,inactive");
  const results = page.getByRole("complementary", { name: "Results" });
  await results.locator(`[data-project-card="${P72}"]`).getByRole("button", { name: /compare/i }).click();
  await results.locator(`[data-project-card="${PADITYA}"]`).getByRole("button", { name: /compare/i }).click();
  const tray = page.getByRole("region", { name: "Compare tray" });
  await expect(tray).toContainText("72 West");
  await tray.getByRole("link", { name: /Compare 2\/4/ }).click();
  await expect(page).toHaveURL(/\/compare\?p=/);
  await expect(page.locator("[data-compare-table] thead th")).toHaveCount(3);
});

test("location review: approving an OSM candidate puts the project on the map", async ({ page }) => {
  const [p] = await db<Array<{ id: number }>>("SELECT id FROM projects WHERE slug = ?", [P72]);
  const [src] = await db<Array<{ id: number }>>("SELECT id FROM sources WHERE code = 'osm'");
  // Test-only candidate (disposable E2E database), shaped like an OSM name-match result.
  await db(
    `INSERT IGNORE INTO location_candidates (project_id, lat, lng, method, score, evidence_json, source_id, source_ref)
     VALUES (?, 19.1136, 72.8697, 'osm_name_match', 0.95, ?, ?, 'https://www.openstreetmap.org/way/e2e-test')`,
    [p.id, JSON.stringify({ osmName: "72 West", candidatesForKey: 1, postcodeMatch: true }), src.id],
  );
  await signIn(page, E2E_ADMIN_EMAIL);
  await page.goto("/admin/locations");
  const card = page.locator("[data-candidate]").filter({ hasText: "72 West" });
  await card.getByRole("button", { name: "Approve" }).click();
  await expect(card).toHaveCount(0); // leaves the pending queue once approved
  const [c] = await db<Array<{ status: string }>>("SELECT status FROM location_candidates WHERE project_id = ?", [p.id]);
  expect(c.status).toBe("approved");

  await page.goto(`/projects/${P72}`);
  await expect(page.getByText(/Location indicative/).first()).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("complementary", { name: "Results" }).getByText(/1 on the map/)).toBeVisible();
  const map = await (await page.request.get("/api/projects/map")).json();
  expect(map.features.map((f: { properties: { slug: string } }) => f.properties.slug)).toEqual([P72]);
});

test("admin editor: sourced price shows on the project page; media needs rights", async ({ page }) => {
  const [p] = await db<Array<{ id: number }>>("SELECT id FROM projects WHERE slug = ?", [P72]);
  await signIn(page, E2E_ADMIN_EMAIL);
  await page.goto(`/admin/projects/${p.id}`);
  // Structured configuration (2026-12-16): unit type select, label generated on save.
  const cfg = page.locator("[data-config-form]");
  await cfg.getByLabel("Unit type").selectOption("2BHK");
  await cfg.getByLabel("Carpet from (sq ft)").fill("650");
  // Prices (2026-12-16): builder asking (public) + optional sellable (staff only), whole rupees or "1.85 Cr".
  await cfg.getByLabel("Builder asking price (₹)").fill("1,85,00,000");
  await cfg.getByLabel("Sellable price (₹, optional)").fill("1.8 Cr");
  await cfg.getByLabel("Source").fill("Developer price sheet received 2026-11-16 (test)");
  await cfg.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText("₹1.85 Cr").first()).toBeVisible();

  // 1x1 PNG uploaded as staff-only → stored but hidden publicly.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
  const up = page.locator("[data-uploader=media]");
  await up.getByLabel("Who can see it").selectOption("unknown");
  await up.locator("input[type=file][multiple]").setInputFiles({ name: "x.png", mimeType: "image/png", buffer: png });
  await expect(up.getByText(/Uploaded/)).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("[data-media-list=media]").getByText("Staff only")).toBeVisible();

  await expect(page.locator("#configurations table [data-sellable]").filter({ hasText: "1,80,00,000" }).first()).toBeVisible();

  await page.goto(`/projects/${P72}`);
  await expect(page.getByText("₹1.85 Cr", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("₹1.85 Cr – ₹1.85 Cr")).toHaveCount(0);
  await expect(page.getByText(/INDICATIVE/i).first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Media" })).toHaveCount(0);

  // Visitors see the asking price but never the sellable price.
  await page.context().clearCookies();
  await page.goto(`/projects/${P72}`);
  await expect(page.getByText("₹1.85 Cr", { exact: true }).first()).toBeVisible();
  const html = await page.content();
  expect(html).not.toContain("1,80,00,000");
  expect(html).not.toContain("18000000");
  expect(html).not.toContain("Sellable");
});

test("visitors save a project on their device (no account) and see it under Saved", async ({ page }) => {
  await page.goto(`/projects/${PADITYA}`);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: "Saved", exact: true })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/projects/${PADITYA}$`));
  await page.goto("/saved");
  await expect(page.getByRole("link", { name: "Aditya Heights" })).toBeVisible();
});

test("Ask AI is removed from the site (owner decision 2026-11-18)", async ({ page, request }) => {
  expect((await request.get("/assistant")).status()).toBe(404);
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Ask AI" })).toHaveCount(0);
});

test("security headers and robots/sitemap", async ({ request }) => {
  const res = await request.get("/");
  expect(res.headers()["content-security-policy"]).toContain("frame-src https://www.youtube-nocookie.com");
  expect(res.headers()["x-content-type-options"]).toBe("nosniff");
  expect(await (await request.get("/robots.txt")).text()).toContain("Disallow: /admin");
  expect(await (await request.get("/sitemap.xml")).text()).toContain(`/projects/${P72}`);
});

for (const path of ["/", `/projects/${P72}`, "/developers", "/areas", "/areas/thane", `/compare?p=${P72},${PADITYA}`, "/compare", "/login"]) {
  test(`accessibility: no serious/critical axe violations on ${path}`, async ({ page }) => {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    // Let one-off animations finish (chat bubble, cookie banner), so contrast is measured on the settled page.
    await page.evaluate(() => Promise.all(document.getAnimations().filter((x) => x.effect?.getTiming().iterations !== Infinity).map((x) => x.finished.catch(() => undefined))));
    const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).exclude(".maplibregl-canvas").analyze();
    const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    expect(bad.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
  });
}
