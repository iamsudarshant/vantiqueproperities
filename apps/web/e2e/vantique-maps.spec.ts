import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { signInAs } from "./helpers";
import { cleanupVantique, SEED, seedVantique } from "./seed-vantique";

/**
 * Owner requests 2026-11-18 (public side): rebrand to Vantique Properties, area-first list, real address under the
 * project name, approximate-location label, highlighted pin + faded neighbours with every map view, collapsible sections.
 */

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await seedVantique();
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

test("rebrand: Vantique Properties title, logo wordmark and no old name", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle(/Vantique Properties/);
  const home = page.getByRole("link", { name: "Vantique Properties", exact: true });
  await expect(home).toBeVisible();
  await expect(home).toHaveAttribute("href", "/");
  const logo = home.getByRole("img", { name: "Vantique Properties" });
  await expect(logo).toBeVisible();
  expect(await logo.getAttribute("src")).toContain("vantique-logo-dark");
  const h = (await logo.boundingBox())!.height;
  expect(h).toBeGreaterThanOrEqual(30);
  expect(h).toBeLessThanOrEqual(41);
  await expect(page.locator("body")).not.toContainText("MMR Property Map");
  await expect(page.locator('meta[property="og:site_name"]')).toHaveAttribute("content", "Vantique Properties");
  await page.goto(`/projects/${SEED.malad.slug}`);
  await expect(page).toHaveTitle(/· Vantique Properties$/);
  await page.goto("/login");
  await expect(page).toHaveTitle(/Staff sign in · Vantique Properties/);
});

test("area-first list: Malad … Borivali projects before everything else", async ({ page }) => {
  // The street address is locked for the public by default (header.address); staff see it.
  await signInAs(page, "agent");
  const request = page.request;
  const res = await request.get("/api/projects?status=");
  const data = (await res.json()) as { items: Array<{ slug: string; address: string | null }> };
  const slugs = data.items.map((i) => i.slug);
  const malad = slugs.indexOf(SEED.malad.slug), thane = slugs.indexOf(SEED.thane.slug);
  expect(malad).toBeGreaterThanOrEqual(0);
  expect(malad).toBeLessThan(thane === -1 ? Infinity : thane);
  expect(data.items[0].address ?? "").toMatch(/Malad|Kandivali|Goregaon|Jogeshwari|Andheri|Borivali/);
  // Another sort keeps that sort.
  const byName = (await (await request.get("/api/projects?status=&sort=name_asc")).json()) as { items: Array<{ name: string }> };
  const names = byName.items.map((i) => i.name);
  expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" })));

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const results = page.getByRole("complementary", { name: "Results" });
  const first = results.locator("[data-project-card]").first();
  await expect(first).toBeVisible();
  await expect(first.locator("[data-card-address]")).toHaveText(/Malad|Kandivali|Goregaon|Jogeshwari|Andheri|Borivali/);
  await expect(results.locator(`[data-project-card="${SEED.malad.slug}"] [data-card-address]`)).toHaveText("Bhoomi Park Road, Malad West, Mumbai 400095");
});

test("project page, public: area line only, no street address, approximate label or map (plan F1)", async ({ page }) => {
  await page.goto(`/projects/${SEED.malad.slug}`);
  await expect(page.locator("[data-project-area]")).toBeVisible();
  await expect(page.locator("[data-project-address]")).toHaveCount(0);
  await expect(page.locator("[data-location-approximate]")).toHaveCount(0);
  await expect(page.locator("#m-address")).toHaveCount(0);
  await expect(page.locator('[data-locked="m-address-locked"]')).toBeVisible();
  expect(await page.content()).not.toContain("Bhoomi Park Road");
});

test("project page, team: real address line, approximate label, highlighted pin with faded neighbours and every view", async ({ page }) => {
  await signInAs(page, "admin");
  await page.goto(`/projects/${SEED.malad.slug}`);
  const addr = page.locator("[data-project-address]");
  await expect(addr).toHaveText("Bhoomi Park Road, Malad West, Mumbai 400095");
  await expect(addr.locator("span")).toHaveAttribute("title", "Bhoomi Park Road, Malad West, Mumbai 400095");
  await expect(page.locator("[data-location-approximate]")).toHaveText("Location approximate (±1 km)");

  const mod = page.locator("#m-address");
  await mod.locator("[data-project-map]").scrollIntoViewIfNeeded();
  await expect(mod.locator('[data-map-ready="true"]')).toBeVisible({ timeout: 30_000 });
  // Highlighted pin (DOM marker with the developer badge) + faded neighbours loaded for the view.
  await expect(mod.getByRole("img", { name: `${SEED.malad.name}: project location` })).toBeVisible();
  await expect.poll(async () => Number(await mod.locator("[data-neighbours]").getAttribute("data-neighbours")), { timeout: 30_000 }).toBeGreaterThanOrEqual(2);

  // Every view: basemaps incl. satellite, 3D, and street-level link-outs at the project's coordinates.
  await mod.getByRole("button", { name: "Views" }).click();
  const panel = mod.getByRole("group", { name: "Map views" });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("radio", { name: /Satellite/ })).toBeVisible();
  await expect(panel.getByRole("link", { name: /Street View/ })).toHaveAttribute("href", /19\.203021,72\.821975/);
  await expect(panel.getByRole("link", { name: /Mapillary/ })).toHaveAttribute("target", "_blank");
  await panel.getByRole("radio", { name: /Satellite/ }).check();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(mod.getByRole("button", { name: "Views" })).toBeFocused();
  // The pin survives the basemap switch.
  await expect(mod.getByRole("img", { name: `${SEED.malad.name}: project location` })).toBeVisible();
  await expect(mod.getByRole("button", { name: "3d" })).toBeVisible();
});

test("sections collapse, remember the choice, and the nav expands its target", async ({ page, isMobile, baseURL }) => {
  await signInAs(page, "admin"); // Land and the map are team-only by default (plan F1)
  // Remembering a collapsed section is a preference: stored only with preferences consent (cookie banner).
  await page.context().addCookies([{ name: "vp_consent", value: "v1.a0.p1", url: baseURL ?? "http://localhost:3100" }]);
  await page.goto(`/projects/${SEED.malad.slug}`);
  const land = page.locator("#m-land");
  const toggle = land.getByRole("button", { name: /Collapse section: Land & ownership/ });
  await toggle.click();
  await expect(land.getByRole("button", { name: /Expand section: Land & ownership/ })).toHaveAttribute("aria-expanded", "false");
  await expect(land.locator("[data-module]")).toBeHidden();
  await page.reload();
  await expect(page.locator("#m-land").getByRole("button", { name: /Expand section: Land & ownership/ })).toBeVisible();
  // The section nav expands the target before scrolling to it.
  const nav = page.getByRole("navigation", { name: "Dossier sections" });
  await nav.getByRole("link", { name: /Land & ownership/ }).filter({ visible: true }).first().click();
  await expect(page.locator("#m-land [data-module]")).toBeVisible();
  // Collapse all / expand all.
  await nav.getByRole("button", { name: "Collapse all" }).filter({ visible: true }).first().click();
  await expect(page.locator("#m-overview [data-module]")).toBeHidden();
  await nav.getByRole("button", { name: "Expand all" }).filter({ visible: true }).first().click();
  await expect(page.locator("#m-overview [data-module]")).toBeVisible();
  // A map inside a reopened section still renders.
  await page.locator("#m-address [data-project-map]").scrollIntoViewIfNeeded();
  await expect(page.locator('#m-address [data-map-ready="true"]')).toBeVisible({ timeout: 30_000 });
  void isMobile;
});

test("no serious or critical axe violations on / and the project page", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator('[data-map-ready="true"]')).toBeVisible({ timeout: 30_000 });
  expect(await axe(page)).toEqual([]);
  // Public project page (locked modules), then the team view with the map.
  await page.goto(`/projects/${SEED.malad.slug}`);
  await expect(page.locator("[data-locked]").first()).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await signInAs(page, "admin");
  await page.goto(`/projects/${SEED.malad.slug}`);
  // The project map mounts lazily when it nears the viewport (plan F7).
  await page.locator("#m-address [data-project-map]").scrollIntoViewIfNeeded();
  await expect(page.locator('#m-address [data-map-ready="true"]')).toBeVisible({ timeout: 30_000 });
  expect(await axe(page)).toEqual([]);
});
