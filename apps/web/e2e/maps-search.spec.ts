import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { createConnection } from "../src/lib/pg-compat";
import { E2E_DATABASE_URL } from "../playwright.config";
import { cleanupVantique, SEED, seedVantique } from "./seed-vantique";
import { signInAs } from "./helpers";

/**
 * Owner requests 2026-11-18 (explore map + search):
 *  1. search suggestions show a short real address;
 *  3. "Search as I move the map": the list follows the map viewport (toggle, URL state);
 *  4. optional Taluka → Locality → Village dropdowns after District;
 *  5. phones: a compact bottom card (≤ 40 % of the viewport) instead of a full-screen popup;
 *  6. desktop: the preview card opens on hover and stays open while the pointer is on it.
 */

test.describe.configure({ mode: "serial" });

const AT = `#map=16.5/${SEED.malad.lat}/${SEED.malad.lng}`;

test.beforeAll(async () => {
  await seedVantique();
  // District / taluka for the cascade (seed-vantique leaves them empty).
  const c = await createConnection(E2E_DATABASE_URL);
  try {
    await c.query(
      `UPDATE projects SET district_id = (SELECT id FROM geo_areas WHERE level = 'district' AND slug = 'mumbai-suburban'),
              taluka_id = (SELECT id FROM geo_areas WHERE level = 'taluka' AND slug = 'borivali')
        WHERE slug IN (?)`,
      [[SEED.malad.slug, SEED.n1.slug, SEED.n2.slug, SEED.unpinned.slug]],
    );
  } finally {
    await c.end();
  }
});
test.afterAll(async () => {
  await cleanupVantique();
});

async function axe(page: Page) {
  // Let one-off animations finish (the cookie banner fades in), so contrast is measured on the settled page.
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).exclude(".maplibregl-canvas").analyze();
  return r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
}

async function mapCentre(page: Page) {
  await expect(page.locator('[data-map-ready="true"]')).toBeVisible({ timeout: 45_000 });
  const box = (await page.locator(".maplibregl-canvas").boundingBox())!;
  return { box, x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Waits until the pins around the seeded project are drawn (slim pins load for the viewport). */
async function waitForPins(page: Page) {
  await expect.poll(() => page.evaluate(() => performance.getEntriesByType("resource").some((e) => e.name.includes("/api/projects/map?") && e.name.includes("slim=1"))), { timeout: 30_000 }).toBe(true);
  await page.waitForTimeout(1200);
}

test("search suggestions show a short real address, not the registry taluka", async ({ page }) => {
  // The street address is locked for the public by default (header.address); staff see it.
  await signInAs(page, "agent");
  await page.goto("/");
  const box = page.getByRole("combobox", { name: /Search projects/ });
  await box.fill("E2E Vq Isle");
  const option = page.getByRole("option", { name: /E2E Vq Isle/ });
  await expect(option).toBeVisible({ timeout: 15_000 });
  await expect(option).toContainText("Bhoomi Park Road, Malad West");
  await expect(option).not.toContainText("400095");
  await expect(option).not.toContainText("Mumbai");
});

test("desktop: the preview card opens on hover, stays open on the card, closes on leave", async ({ page, isMobile }) => {
  test.skip(isMobile, "hover is a desktop (fine pointer) behaviour");
  await signInAs(page, "agent"); // the card street address is staff-only by default
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/?status=${AT}`);
  const c = await mapCentre(page);
  await waitForPins(page);
  await page.mouse.move(c.x - 60, c.y - 60);
  await page.mouse.move(c.x, c.y, { steps: 5 });
  const card = page.locator(".vp-card-popup");
  await expect(card).toBeVisible({ timeout: 10_000 });
  await expect(card.locator(".vp-card-title")).toHaveText(SEED.malad.name);
  // Details load on demand for slim pins.
  await expect(card.locator(".vp-card-addr")).toHaveText("Bhoomi Park Road, Malad West, Mumbai 400095", { timeout: 10_000 });
  // Moving onto the card keeps it open; its links work.
  const link = card.getByRole("link", { name: "View project" });
  const lb = (await link.boundingBox())!;
  await page.mouse.move(lb.x + lb.width / 2, lb.y + lb.height / 2, { steps: 4 });
  await page.waitForTimeout(600);
  await expect(card).toBeVisible();
  await expect(link).toHaveAttribute("href", `/projects/${SEED.malad.slug}`);
  expect(await axe(page)).toEqual([]);
  // Leaving the card closes it.
  await page.mouse.move(c.box.x + 20, c.box.y + c.box.height - 20, { steps: 4 });
  await expect(card).toBeHidden({ timeout: 5_000 });
  // A click pins it: it stays open after the pointer leaves.
  await page.mouse.click(c.x, c.y);
  await expect(card).toBeVisible();
  await page.mouse.move(c.box.x + 20, c.box.y + 120, { steps: 4 });
  await page.waitForTimeout(700);
  await expect(card).toBeVisible();
});

for (const vp of [{ width: 375, height: 812 }, { width: 390, height: 844 }]) {
  test(`phone ${vp.width}x${vp.height}: compact bottom card, closable, map still usable`, async ({ page, isMobile }) => {
    test.skip(!isMobile, "touch layout");
    await signInAs(page, "agent"); // the card street address is staff-only by default
    await page.setViewportSize(vp);
    await page.goto(`/?status=${AT}`);
    const c = await mapCentre(page);
    await waitForPins(page);
    await page.touchscreen.tap(c.x, c.y);
    const sheet = page.locator("[data-map-sheet]");
    await expect(sheet).toBeVisible({ timeout: 10_000 });
    await expect(sheet.locator(".vp-card-title")).toHaveText(SEED.malad.name);
    await expect(sheet.locator(".vp-card-addr")).toHaveText(/Malad West/, { timeout: 10_000 });
    const sb = (await sheet.boundingBox())!;
    expect(sb.height).toBeLessThanOrEqual(vp.height * 0.4 + 1);
    expect(sb.x).toBeGreaterThanOrEqual(0);
    expect(sb.x + sb.width).toBeLessThanOrEqual(vp.width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(vp.width);
    // No floating popup on phones.
    await expect(page.locator(".vp-card-popup")).toHaveCount(0);
    // 44 px targets.
    const close = sheet.getByRole("button", { name: "Close project preview" });
    const cb = (await close.boundingBox())!;
    expect(Math.min(cb.width, cb.height)).toBeGreaterThanOrEqual(44);
    const view = sheet.getByRole("link", { name: "View project" });
    expect((await view.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await axe(page)).toEqual([]);
    await close.tap();
    await expect(sheet).toBeHidden();
    // Tapping the empty map closes it too.
    await page.touchscreen.tap(c.x, c.y);
    await expect(sheet).toBeVisible();
    await page.touchscreen.tap(c.box.x + 30, c.box.y + 150);
    await expect(sheet).toBeHidden();
  });
}

test("the list follows the map: only projects in view, toggle restores all", async ({ page, isMobile }) => {
  test.skip(isMobile, "desktop results panel");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/?status=${AT}`);
  const results = page.getByRole("complementary", { name: "Results" });
  const c = await mapCentre(page);
  await waitForPins(page);
  // First view: every project (the list follows only after the person moves the map).
  await expect(page).not.toHaveURL(/view=/);
  await expect(results.locator("[data-results-count]")).toContainText(/^\s*[\d,]+ projects\s*$/);
  // Pan a little (from an empty spot).
  await page.mouse.move(c.x + 200, c.y + 160);
  await page.mouse.down();
  await page.mouse.move(c.x + 160, c.y + 130, { steps: 6 });
  await page.mouse.up();
  await expect(page).toHaveURL(/[?&]view=/, { timeout: 10_000 });
  await expect(results.locator("[data-results-count]")).toContainText("in this map area");
  await expect(results.locator(`[data-project-card="${SEED.malad.slug}"]`)).toBeVisible({ timeout: 15_000 });
  await expect(results.locator(`[data-project-card="${SEED.thane.slug}"]`)).toHaveCount(0);
  await expect(results.locator(`[data-project-card="${SEED.unpinned.slug}"]`)).toHaveCount(0);
  await expect(results.getByRole("button", { name: "Remove filter: In the map area" })).toBeVisible();
  // The view survives a reload (URL state).
  await page.reload();
  await expect(page.getByRole("complementary", { name: "Results" }).locator("[data-results-count]")).toContainText("in this map area");
  // Turning "Search as I move the map" off lists everything again.
  await page.getByRole("complementary", { name: "Results" }).getByLabel("Search as I move the map").uncheck();
  await expect(page).not.toHaveURL(/view=/);
  await expect(page).toHaveURL(/follow=0/);
  await expect(page.getByRole("complementary", { name: "Results" }).locator("[data-results-count]")).not.toContainText("in this map area");
});

test("cascading location filters: Taluka → Locality → Village from real data", async ({ page, isMobile }) => {
  test.skip(isMobile, "desktop filter panel (the mobile sheet renders the same component)");
  await page.setViewportSize({ width: 1440, height: 900 });
  // Public visitors: Locality is the PIN code and Village part of the filed street address, both locked by default
  // under header.address (review 2026-11-24), so only the taluka level is offered and a locality in the URL is ignored.
  await page.goto("/?district=mumbai-suburban&taluka=borivali");
  const publicPanel = page.getByRole("complementary", { name: "Filters" });
  await expect(publicPanel.getByLabel(/Taluka or ward/)).toBeVisible();
  await expect(publicPanel.getByLabel(/Locality/)).toHaveCount(0);
  const facets = await (await page.request.get("/api/projects/facets?district=mumbai-suburban&taluka=borivali")).json();
  expect(facets.localities).toEqual([]);
  expect(facets.villages).toEqual([]);
  // Staff see the whole cascade.
  await signInAs(page, "agent");
  await page.goto("/?district=mumbai-suburban");
  const panel = page.getByRole("complementary", { name: "Filters" });
  const taluka = panel.getByLabel(/Taluka or ward/);
  await expect(taluka.locator("option", { hasText: /^Borivali \(/ })).toHaveCount(1);
  await taluka.selectOption("borivali");
  await expect(page).toHaveURL(/taluka=borivali/);
  const locality = panel.getByLabel(/Locality/);
  await expect(locality.locator('option[value="400095"]')).toHaveText(/^Malad West · 400095 \(\d+\)$/, { timeout: 15_000 });
  await locality.selectOption("400095");
  await expect(page).toHaveURL(/locality=400095/);
  const village = panel.getByLabel(/Village/);
  await expect(village.locator('option[value="Malvani"]')).toHaveCount(1, { timeout: 15_000 });
  await village.selectOption("Malvani");
  await expect(page).toHaveURL(/village=Malvani/);
  const results = page.getByRole("complementary", { name: "Results" });
  await expect(results.locator(`[data-project-card="${SEED.unpinned.slug}"]`)).toBeVisible({ timeout: 15_000 });
  await expect(results.locator(`[data-project-card="${SEED.malad.slug}"]`)).toHaveCount(0);
  expect(await axe(page)).toEqual([]);
  // Changing a parent clears its children.
  await taluka.selectOption("");
  await expect(page).not.toHaveURL(/locality=|village=/);
  await expect(page).toHaveURL(/district=mumbai-suburban/);
});
