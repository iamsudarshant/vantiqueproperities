import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { createConnection, type RowDataPacket } from "../src/lib/pg-compat";
import { E2E_ADMIN_EMAIL, E2E_DATABASE_URL } from "../playwright.config";
import { signIn } from "./helpers";
import { cleanupVantique, SEED, seedVantique } from "./seed-vantique";

/**
 * Admin pin tool (owner request 2026-11-18). Regression for "if I select any pin in the map it's not showing":
 * clicking the map must show the pin, fill latitude/longitude, and save only after an explicit confirmation.
 */

test.describe.configure({ mode: "serial" });

let ids = { maladId: 0, unpinnedId: 0 };
test.beforeAll(async () => {
  ids = await seedVantique();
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

async function dbLocation(id: number) {
  const c = await createConnection(E2E_DATABASE_URL);
  try {
    const [[r]] = await c.query<RowDataPacket[]>("SELECT lat, lng, location_status FROM projects WHERE id = ?", [id]);
    return r as { lat: string | null; lng: string | null; location_status: string };
  } finally {
    await c.end();
  }
}

test("unpinned queue lists MahaRERA-assessed projects first and opens the pin editor", async ({ page }) => {
  await signIn(page, E2E_ADMIN_EMAIL);
  await page.goto("/admin/locations?tab=unpinned");
  await expect(page.getByRole("link", { name: "Unpinned projects" })).toHaveAttribute("aria-current", "page");
  const rows = page.locator("[data-unpinned-row]");
  await expect(rows.first()).toHaveAttribute("data-unpinned-row", String(ids.unpinnedId));
  await expect(rows.first()).toContainText("MahaRERA assessed");
  await expect(rows.first()).toContainText("Marve Road, Malvani, Malad West, Mumbai 400095");
  // The approximate pin (±1 km) is listed for refinement too.
  await expect(page.locator(`[data-unpinned-row="${ids.maladId}"]`)).toContainText("Approximate ±1 km");
  await page.getByRole("link", { name: `Open pin editor for ${SEED.unpinned.name}` }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/projects/${ids.unpinnedId}#location$`));
});

test("click the map: pin shows, lat/long fill in, save needs a confirmation", async ({ page }) => {
  await signIn(page, E2E_ADMIN_EMAIL);
  await page.goto(`/admin/projects/${ids.unpinnedId}#location`);
  const editor = page.locator(`[data-pin-editor="${ids.unpinnedId}"]`);
  await expect(editor.locator('[data-map-ready="true"]')).toBeVisible({ timeout: 30_000 });
  await expect(editor.locator("[data-rera-address]")).toHaveText("Marve Road, Malvani, Malad West, Mumbai 400095");
  const evidence = editor.getByLabel(/Evidence for this location/);
  await expect(evidence).toHaveValue(/^Pinned on map by .+ on \d{1,2} [A-Z][a-z]{2} \d{4}$/);
  const lat = editor.getByLabel("Latitude"), lng = editor.getByLabel("Longitude");
  await expect(lat).toHaveValue("");

  // Click the map: a draft pin appears (the bug: it did not) and the inputs fill in.
  const map = editor.locator("[data-map-ready]");
  await map.scrollIntoViewIfNeeded();
  const box = (await map.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.6);
  await expect(editor.getByRole("img", { name: `${SEED.unpinned.name}: new pin, not saved` })).toBeVisible();
  await expect(lat).toHaveValue(/^1[89]\.\d+$/);
  await expect(lng).toHaveValue(/^7[23]\.\d+$/);
  await expect(editor.locator("[data-pin-state]")).toHaveAttribute("data-pin-state", "draft");

  // Pasting "lat, lng" (or a map link) into a field fills both.
  await lat.focus();
  await page.evaluate(() => {
    const el = document.activeElement as HTMLInputElement;
    const dt = new DataTransfer();
    dt.setData("text", "https://www.google.com/maps/@19.2029,72.8231,18z");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await expect(lat).toHaveValue("19.2029");
  await expect(lng).toHaveValue("72.8231");

  // Nothing is saved before the confirmation.
  expect((await dbLocation(ids.unpinnedId)).location_status).toBe("pending");
  await editor.getByRole("button", { name: "Save pin…" }).click();
  const confirm = editor.locator("[data-confirm-save]");
  await expect(confirm).toContainText(`Save this pin for ${SEED.unpinned.name}?`);
  await expect(confirm.getByRole("button", { name: "Confirm and save" })).toBeFocused();
  expect((await dbLocation(ids.unpinnedId)).location_status).toBe("pending");
  await confirm.getByRole("button", { name: "Confirm and save" }).click();
  await expect(editor.getByText("Location saved as verified.")).toBeVisible();
  const saved = await dbLocation(ids.unpinnedId);
  expect(saved.location_status).toBe("verified");
  expect(Number(saved.lat)).toBeCloseTo(19.2029, 5);
  expect(Number(saved.lng)).toBeCloseTo(72.8231, 5);
  await expect(editor.locator("[data-pin-state]")).toHaveAttribute("data-pin-state", "saved");
  await expect(editor.getByRole("img", { name: `${SEED.unpinned.name}: saved pin` })).toBeVisible();
});

test("pin editor shows faded neighbours; a basemap switch keeps the pin and click-to-pin; no serious axe issues", async ({ page }) => {
  await signIn(page, E2E_ADMIN_EMAIL);
  await page.goto(`/admin/projects/${ids.maladId}#location`);
  const editor = page.locator(`[data-pin-editor="${ids.maladId}"]`);
  await expect(editor.locator('[data-map-ready="true"]')).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => Number(await editor.locator("[data-neighbours]").getAttribute("data-neighbours")), { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
  const before = await editor.getByLabel("Latitude").inputValue();
  // Basemap switch (Views → Satellite) keeps the pin and the click-to-pin handler.
  await editor.getByRole("button", { name: "Views" }).click();
  await editor.getByRole("radio", { name: /Satellite/ }).check();
  await editor.getByRole("button", { name: "Close map views" }).click();
  await expect(editor.getByRole("img", { name: `${SEED.malad.name}: saved pin` })).toBeVisible();
  const map = editor.locator("[data-map-ready]");
  const box = (await map.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.75);
  await expect(editor.locator("[data-pin-state]")).toHaveAttribute("data-pin-state", "draft");
  expect(await editor.getByLabel("Latitude").inputValue()).not.toBe(before);
  expect(await axe(page)).toEqual([]);
});
