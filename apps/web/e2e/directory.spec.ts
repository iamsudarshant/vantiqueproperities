import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { createConnection, type ResultSetHeader, type RowDataPacket } from "../src/lib/pg-compat";
import path from "node:path";
import { E2E_ADMIN_EMAIL, E2E_DATABASE_URL } from "../playwright.config";
import { signIn } from "./helpers";

/**
 * Owner requests 2026-11-18: find a developer by project name on /developers, the /projects index + "Projects" nav item,
 * and admin developer mapping (link / unlink promoters, audited). Seeds and removes its own rows in the E2E database.
 */
test.describe.configure({ mode: "serial" });

const SHOTS = process.env.D2_SHOTS_DIR ?? path.resolve(__dirname, "..", "..", "..", "data", "design-shots");
const DEVS: Array<[number, string, string]> = [
  [910001, "KESTRELWAY HOMES PRIVATE LIMITED", "e2e-dir-kestrelway-homes"],
  [910002, "KESTRELWAY SKYLINE LLP", "e2e-dir-kestrelway-skyline"],
];
// [devId, rera, slug, name, units, pincode]
const PROJECTS: Array<[number, string, string, string, number, string]> = [
  [910001, "P51800097701", "e2e-dir-kestrelway-towers-a", "Kestrelway Towers - Tower A", 520, "400064"],
  [910001, "P51800097702", "e2e-dir-kestrelway-towers-b", "Kestrelway Towers - Tower B", 310, "400064"],
  [910001, "P51800097703", "e2e-dir-kestrelway-gardens", "Kestrelway Gardens", 140, "400067"],
  [910002, "P51800097704", "e2e-dir-bhoomi-park", "Bhoomi Park", 120, "400067"],
];
const DEV_IDS = DEVS.map(([id]) => id);
const BRAND = "Kestrelway Group";

async function cleanup() {
  const db = await createConnection(E2E_DATABASE_URL);
  try {
    const [groups] = await db.query<RowDataPacket[]>("SELECT id FROM developer_groups WHERE name = ?", [BRAND]);
    const gids = groups.map((g) => Number(g.id));
    await db.query("DELETE FROM rera_registrations WHERE rera_id IN (?)", [PROJECTS.map((p) => p[1])]);
    await db.query("DELETE FROM projects WHERE slug IN (?)", [PROJECTS.map((p) => p[2])]);
    await db.query("DELETE FROM record_history WHERE entity = 'developer' AND entity_id IN (?)", [DEV_IDS.map(String)]);
    await db.query("DELETE FROM audit_log WHERE action LIKE 'brand.%' AND ((entity_type = 'developer' AND entity_id IN (?)) OR (entity_type = 'developer_group' AND entity_id IN (?)))", [
      DEV_IDS.map(String), gids.length ? gids.map(String) : ["-1"],
    ]);
    await db.query("DELETE FROM developers WHERE id IN (?)", [DEV_IDS]); // cascades brand_links
    if (gids.length) await db.query("DELETE FROM developer_groups WHERE id IN (?)", [gids]); // cascades brand_groups
  } finally {
    await db.end();
  }
}

test.beforeAll(async () => {
  await cleanup();
  const db = await createConnection(E2E_DATABASE_URL);
  try {
    const [[src]] = await db.query<RowDataPacket[]>("SELECT id FROM sources ORDER BY id LIMIT 1");
    for (const [id, name, slug] of DEVS) {
      await db.query("INSERT INTO developers (id, legal_name, normalized_name, slug, promoter_type) VALUES (?, ?, ?, ?, ?)", [id, name, name, slug, name.endsWith("LLP") ? "llp" : "company"]);
    }
    for (const [devId, rera, slug, name, units, pin] of PROJECTS) {
      const [r] = await db.query<ResultSetHeader>(
        `INSERT INTO projects (slug, seed_rera_id, name, developer_id, pincode, is_published, derived_status, latest_completion, total_units, location_status, area_rank)
         VALUES (?, ?, ?, ?, ?, 1, 'ongoing', '2028-06-30', ?, 'pending', ?)`,
        [slug, rera, name, devId, pin, units, pin === "400064" ? 1 : 2],
      );
      await db.query(
        `INSERT INTO rera_registrations (rera_id, project_id, developer_id, registered_name, promoter_name_raw, status, source_id, snapshot_as_of, registration_date, total_units)
         VALUES (?, ?, ?, ?, ?, 'ongoing', ?, '2026-11-14', '2024-02-01', ?)`,
        [rera, r.insertId, devId, name.toUpperCase(), DEVS.find((d) => d[0] === devId)![1], src.id, units],
      );
    }
  } finally {
    await db.end();
  }
});
test.afterAll(cleanup);

async function axe(page: Page) {
  // Let one-off animations finish (the cookie banner fades in), so contrast is measured on the settled page.
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  return r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
}

const width = (page: Page) => page.viewportSize()?.width ?? 0;

// Review widths requested by the owner: 375 (mobile project) and 1440 (desktop project).
test.beforeEach(async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 375, height: 812 } : { width: 1440, height: 900 });
});

test("developers: a project name finds its developer, with 'known for' and A–Z / area filters", async ({ page }) => {
  await page.goto("/developers");
  await page.getByRole("searchbox", { name: "Search developers or projects" }).fill("Bhoomi Park");
  await page.getByRole("search", { name: "Search developers or projects" }).getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(/q=Bhoomi\+Park/);
  const card = page.locator('[data-developer-card="e2e-dir-kestrelway-skyline"]');
  await expect(card).toBeVisible();
  await expect(card.locator("[data-matched-project]")).toHaveText(/Developer of Bhoomi Park/);
  expect(await axe(page)).toEqual([]);
  await page.screenshot({ path: path.join(SHOTS, `d2-developers-search-${width(page)}.png`), fullPage: true });

  await page.goto("/developers?letter=K&area=malad");
  const homes = page.locator('[data-developer-card="e2e-dir-kestrelway-homes"]');
  await expect(homes).toBeVisible();
  await expect(homes.locator("[data-known-for]")).toContainText("Kestrelway Towers - Tower A");
  await expect(homes.locator("[data-known-for]")).toContainText("830 units"); // two towers counted together
  await expect(page.locator('[data-developer-card="e2e-dir-kestrelway-skyline"]')).toHaveCount(0); // not in Malad
  await expect(page.getByRole("navigation", { name: "Filter by first letter" }).getByRole("link", { name: "K", exact: true })).toHaveAttribute("aria-current", "page");
  expect(await axe(page)).toEqual([]);
  await page.screenshot({ path: path.join(SHOTS, `d2-developers-filters-${width(page)}.png`), fullPage: false });
});

test("projects: nav item, search by project / developer, area chips", async ({ page, isMobile }) => {
  await page.goto("/developers");
  if (isMobile) {
    await page.getByRole("button", { name: "Open menu" }).click();
    await page.locator("#mobile-nav").getByRole("link", { name: "Projects" }).click();
  } else {
    await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Projects" }).click();
  }
  await expect(page).toHaveURL(/\/projects$/);
  await expect(page.getByRole("heading", { level: 1, name: "Projects" })).toBeVisible();
  if (!isMobile) await expect(page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Projects" })).toHaveAttribute("aria-current", "page");
  await expect(page).toHaveTitle(/Projects/);

  await page.getByRole("searchbox", { name: "Search projects" }).fill("Kestrelway");
  await page.getByRole("search", { name: "Search projects" }).getByRole("button", { name: "Search" }).click();
  await expect(page.locator('[data-project-card="e2e-dir-kestrelway-gardens"]')).toBeVisible();
  // Developer legal name also matches: "Bhoomi Park" is by Kestrelway Skyline LLP.
  await expect(page.locator('[data-project-card="e2e-dir-bhoomi-park"]')).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await page.screenshot({ path: path.join(SHOTS, `d2-projects-search-${width(page)}.png`), fullPage: true });

  await page.getByRole("navigation", { name: "Filter by area" }).getByRole("link", { name: "Malad" }).click();
  await expect(page).toHaveURL(/area=malad/);
  await expect(page.locator('[data-project-card="e2e-dir-kestrelway-towers-a"]')).toBeVisible();
  await expect(page.locator('[data-project-card="e2e-dir-bhoomi-park"]')).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Projects in Malad");
});

test("admin: create a developer, link suggested promoters, unlink with audit; public pages follow", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "mobile", "admin flow runs once (desktop)");
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, E2E_ADMIN_EMAIL);
  await page.goto("/admin/developers");
  await expect(page.getByRole("heading", { level: 1, name: "Developer mapping" })).toBeVisible();
  const create = page.getByRole("form", { name: "Create developer" });
  await create.getByLabel("Developer name").fill(BRAND);
  await create.getByLabel("Website").fill("https://kestrelway.example");
  await create.getByRole("button", { name: "Create developer" }).click();
  await expect(page).toHaveURL(/\/admin\/developers\/\d+\?created=1/);
  await expect(page.getByRole("heading", { level: 1, name: BRAND })).toBeVisible();

  // Suggestions (name / project signals) list both promoters; nothing is linked yet.
  const sug = page.getByRole("table", { name: "Suggested promoters" });
  await expect(sug.getByRole("link", { name: "KESTRELWAY HOMES PRIVATE LIMITED" })).toBeVisible();
  await expect(sug.getByRole("link", { name: "KESTRELWAY SKYLINE LLP" })).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await page.screenshot({ path: path.join(SHOTS, "d2-admin-developer-1440.png"), fullPage: true });

  await sug.getByRole("checkbox", { name: "Select KESTRELWAY HOMES PRIVATE LIMITED" }).check();
  await sug.getByRole("checkbox", { name: "Select KESTRELWAY SKYLINE LLP" }).check();
  const sugForm = page.locator("form", { has: sug });
  await sugForm.getByRole("radio", { name: /Confirmed/ }).check();
  await sugForm.getByLabel("Evidence (URL or note)").fill("Kestrelway brochure lists both companies");
  page.once("dialog", (d) => d.accept());
  await sugForm.getByRole("button", { name: "Link selected" }).click();
  // The page re-renders: both promoters move from the suggestions into the linked table.
  await expect(page.getByText("2 confirmed · 0 suggested")).toBeVisible();
  await expect(sug).toHaveCount(0);

  await page.reload();
  const members = page.getByRole("table", { name: "Promoters linked to this developer" });
  await expect(members.locator("[data-member]")).toHaveCount(2);
  await expect(members.getByText("confirmed", { exact: true })).toHaveCount(2);

  // Public: one developer card with both legal entities; the project page names the developer.
  const pub = await page.context().newPage();
  await pub.goto("/developers?q=Bhoomi%20Park");
  await expect(pub.locator("[data-developer-card]").first()).toContainText(BRAND);
  await expect(pub.locator("[data-developer-card]").first().locator("[data-matched-project]")).toHaveText(/Developer of Bhoomi Park/);
  await pub.goto("/projects/e2e-dir-bhoomi-park");
  await expect(pub.locator("[data-project-brand]")).toContainText(BRAND);

  // Unlink one promoter (confirm dialog), audited.
  page.once("dialog", (d) => d.accept());
  await members.getByRole("button", { name: "Unlink KESTRELWAY SKYLINE LLP" }).click();
  await expect(members.locator("[data-member]")).toHaveCount(1);
  await page.setViewportSize({ width: 375, height: 800 });
  await page.screenshot({ path: path.join(SHOTS, "d2-admin-developer-375.png"), fullPage: false });

  await pub.goto("/developers?q=Bhoomi%20Park");
  await expect(pub.locator('[data-developer-card="e2e-dir-kestrelway-skyline"]')).toBeVisible();
  await pub.goto("/projects/e2e-dir-bhoomi-park");
  await expect(pub.locator("[data-project-brand]")).toHaveCount(0);
  await pub.close();

  const db = await createConnection(E2E_DATABASE_URL);
  try {
    const [rows] = await db.query<RowDataPacket[]>(
      "SELECT action, actor_id, entity_type, entity_id FROM audit_log WHERE action LIKE 'brand.%' AND ((entity_type = 'developer' AND entity_id IN (?)) OR entity_type = 'developer_group') ORDER BY id",
      [DEV_IDS.map(String)],
    );
    const actions = rows.map((r) => r.action);
    expect(actions).toContain("brand.create");
    expect(actions).toContain("brand.update"); // website
    expect(actions.filter((a) => a === "brand.link")).toHaveLength(2);
    expect(actions).toContain("brand.unlink");
    expect(rows.every((r) => r.actor_id != null)).toBe(true);
    const [[link]] = await db.query<RowDataPacket[]>("SELECT status FROM brand_links WHERE developer_id = 910001 AND unlinked_at IS NULL");
    expect(link.status).toBe("confirmed");
  } finally {
    await db.end();
  }
});
