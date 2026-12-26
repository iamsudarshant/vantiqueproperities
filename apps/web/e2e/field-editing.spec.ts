import { expect, test } from "@playwright/test";
import { createConnection } from "../src/lib/pg-compat";
import { E2E_DATABASE_URL } from "../playwright.config";
import { signInAs } from "./helpers";

/**
 * Field editing by staff (owner request 2026-12-16): an AGENT adds a draft project for a developer, drops its pin with
 * the device GPS, adds site contacts (staff only), structured configurations (converted, jodi) and a document.
 */
test.use({ geolocation: { latitude: 19.119712, longitude: 72.846823, accuracy: 9 }, permissions: ["geolocation"] });

async function db<T>(sql: string, params: unknown[] = []): Promise<T> {
  const c = await createConnection(E2E_DATABASE_URL);
  try {
    return (await c.query(sql, params))[0] as T;
  } finally {
    await c.end();
  }
}

// This spec publishes pinned test projects; unpublish them so later specs' public map counts are unaffected.
test.afterAll(async () => {
  await db("UPDATE projects SET is_published = 0 WHERE slug LIKE 'e2e-field-tower-%'");
});

test("agent: new draft project, GPS pin, contacts, jodi configuration, staff-only document", async ({ page }) => {
  test.setTimeout(180_000);
  // Its own developer, so the spec does not depend on another spec's import (E2E database only).
  await db("INSERT IGNORE INTO developers (legal_name, normalized_name, slug) VALUES ('E2E FIELD DEVELOPERS LLP', 'e2e field developers llp', 'e2e-field-developers-llp')");
  const [dev] = await db<Array<{ id: number }>>("SELECT id FROM developers WHERE slug = 'e2e-field-developers-llp'");
  await signInAs(page, "agent");

  await page.goto(`/admin/projects/new?developer=${dev.id}`);
  const name = `E2E Field Tower ${Date.now().toString(36)}`;
  await page.locator("#np-name").fill(name);
  await page.locator("#np-district").selectOption({ label: "Mumbai Suburban" });
  await page.locator("#np-src").fill("Site visit, e2e test");
  await page.getByRole("button", { name: "Create draft project" }).click();
  await expect(page).toHaveURL(/\/admin\/projects\/\d+\?created=1/);
  const id = Number(page.url().match(/projects\/(\d+)/)![1]);
  // Agents edit field data but do not publish or edit the registry record.
  await expect(page.getByRole("button", { name: "Publish" })).toHaveCount(0);
  await expect(page.locator("#registry")).toHaveCount(0);
  await expect(page.locator("[data-manual-project]")).toBeVisible();

  await page.getByRole("button", { name: "Use my current location (GPS)" }).click();
  await expect(page.getByText(/GPS pin, accuracy ±9 m/)).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Save pin…" }).click();
  await page.getByRole("button", { name: "Confirm and save" }).click();
  await expect(page.getByText("Location saved as verified.")).toBeVisible();
  const [p] = await db<Array<{ lat: string; location_accuracy_m: number; is_published: number; slug: string }>>("SELECT lat, location_accuracy_m, is_published, slug FROM projects WHERE id = ?", [id]);
  expect(Number(p.lat)).toBeCloseTo(19.119712, 5);
  expect(p.location_accuracy_m).toBe(9);
  expect(p.is_published).toBe(0);

  const cs = page.locator("#contacts");
  await cs.getByLabel("Name").fill("E2E Priya");
  await cs.getByLabel("Phone", { exact: true }).fill("98201 23456");
  await cs.getByRole("button", { name: "Add contact" }).click();
  await expect(cs.getByRole("link", { name: "+919820123456" })).toBeVisible();

  const cfg = page.locator("[data-config-form]");
  await cfg.getByLabel(/^Jodi/).check();
  await cfg.getByLabel("Unit 1").selectOption("2BHK");
  await cfg.getByLabel("Unit 2", { exact: true }).selectOption("1BHK");
  await cfg.getByLabel("Source").fill("Site visit, e2e test");
  await cfg.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.locator("#configurations table").getByRole("cell", { name: "Jodi: 1 BHK + 2 BHK", exact: true })).toBeVisible();

  const du = page.locator("[data-uploader=documents]");
  await du.getByLabel("Document type").selectOption("price_sheet");
  await du.getByLabel("Who can see it").selectOption("owned");
  await du.locator("input[type=file][multiple]").setInputFiles({ name: "cost.pdf", mimeType: "application/pdf", buffer: Buffer.from(`%PDF-1.4\n% e2e ${Date.now()} ${Math.random()}\n%%EOF\n`) }); // unique bytes: identical files are de-duplicated
  await expect(du.getByText(/Uploaded/)).toBeVisible({ timeout: 30_000 });
  const [doc] = await db<Array<{ rights: string; is_public: number }>>(
    "SELECT m.rights, m.is_public FROM media_assets m JOIN project_media pm ON pm.media_id = m.id WHERE pm.project_id = ? AND pm.role = 'price_sheet'", [id],
  );
  expect(doc).toMatchObject({ rights: "link_only", is_public: 0 }); // price sheets are always staff-only

  // Contacts never reach the public page (published by an editor).
  await db("UPDATE projects SET is_published = 1 WHERE id = ?", [id]);
  await page.context().clearCookies();
  await page.goto(`/projects/${p.slug}`);
  await expect(page.getByText("No MahaRERA registration linked yet")).toBeVisible();
  const html = await page.content();
  expect(html).not.toContain("E2E Priya");
  expect(html).not.toContain("9820123456");
});
