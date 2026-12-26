import { expect, test } from "@playwright/test";
import { E2E_TEST_MPIN } from "../playwright.config";
import { LOCK_SEED, seedLockProjects, signInAs, unpublishLockProjects } from "./helpers";

/**
 * Owner request 2026-12-16: signed-in staff edit a project from the public page. "Edit whole project" opens the admin
 * editor; a section button opens only that section. Editing asks for the MPIN (sign-in counts for 30 minutes).
 * The header's Admin link goes to the admin area on every screen size.
 */
let projectId = 0;
test.beforeAll(async () => {
  projectId = (await seedLockProjects()).aId;
});
// The seeded projects are published with pins; unpublish them so later specs' map counts are unaffected.
test.afterAll(async () => {
  await unpublishLockProjects();
});

test("visitors see no edit controls and no Admin link", async ({ page }) => {
  await page.goto(`/projects/${LOCK_SEED.a.slug}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator("[data-staff-edit-bar]")).toHaveCount(0);
  await expect(page.locator("[data-edit-button]")).toHaveCount(0);
  await expect(page.locator("[data-admin-link]")).toHaveCount(0);
});

test("staff: Admin link on a phone, section edit right after sign-in", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInAs(page, "agent");
  await page.goto(`/projects/${LOCK_SEED.a.slug}`);
  const admin = page.locator("[data-admin-link]");
  await expect(admin).toBeVisible();

  const bar = page.locator("[data-staff-edit-bar]");
  await expect(bar).toBeVisible();
  // Agents get the field sections only.
  await expect(bar.locator('[data-edit-button="registrations"]')).toHaveCount(0);
  // Fresh sign-in: no MPIN prompt, straight to the one section.
  await bar.locator('[data-edit-button="configurations"]').click();
  await expect(page).toHaveURL(new RegExp(`/admin/projects/${projectId}[?]section=configurations`));
  await expect(page.locator('[data-section-focus="configurations"]')).toBeVisible();
  await expect(page.locator("#configurations")).toBeVisible();
  await expect(page.locator("#contacts")).toBeHidden();
  await page.locator("[data-show-all-sections]").click();
  await expect(page.locator("#contacts")).toBeVisible();

  await page.goto(`/projects/${LOCK_SEED.a.slug}`);
  await admin.click();
  await expect(page).toHaveURL(/\/admin$/);
});

test("expired confirmation: Edit asks for the MPIN; wrong PIN refused; editor page also guarded", async ({ page, context }) => {
  await signInAs(page, "editor");
  await context.clearCookies({ name: "vp_edit_unlock" });

  // Direct visit to the editor redirects to the MPIN page.
  await page.goto(`/admin/projects/${projectId}`);
  await expect(page).toHaveURL(/\/unlock\?next=/);
  await expect(page.locator("[data-unlock-page]")).toBeVisible();

  await page.goto(`/projects/${LOCK_SEED.a.slug}`);
  await page.locator("[data-staff-edit-bar]").getByRole("button", { name: "Edit whole project" }).click();
  const dialog = page.locator("[data-unlock-dialog][open]");
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Your MPIN", { exact: true }).fill("000000");
  await dialog.getByRole("button", { name: "Confirm and edit" }).click();
  await expect(dialog.getByText("That MPIN is not correct.")).toBeVisible();
  await dialog.getByLabel("Your MPIN", { exact: true }).fill(E2E_TEST_MPIN);
  await dialog.getByRole("button", { name: "Confirm and edit" }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/projects/${projectId}$`));
  await expect(page.getByRole("navigation", { name: "Editor sections" })).toBeVisible();

  // Now confirmed: section buttons are plain links.
  await page.goto(`/projects/${LOCK_SEED.a.slug}`);
  await expect(page.locator('[data-staff-edit-bar] a[data-edit-button="registrations"]')).toBeVisible();
});

test("staff notes: staff add, visitors never see, only admins delete", async ({ page, browser }) => {
  const text = `E2E note ${Date.now()}: sample flat ready in Tower B`;
  await signInAs(page, "agent");
  await page.goto(`/projects/${LOCK_SEED.a.slug}`);
  const notes = page.locator("[data-project-notes]");
  await notes.getByLabel("Add a note").fill(text);
  await notes.getByRole("button", { name: "Add note" }).click();
  await expect(notes.getByText(text)).toBeVisible();
  await expect(notes.getByRole("button", { name: /Delete/ })).toHaveCount(0); // agents cannot delete

  const anon = await browser.newContext();
  const visitor = await anon.newPage();
  await visitor.goto(`/projects/${LOCK_SEED.a.slug}`);
  await expect(visitor.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(visitor.locator("[data-project-notes]")).toHaveCount(0);
  expect(await visitor.content()).not.toContain(text);
  await anon.close();

  await page.context().clearCookies();
  await signInAs(page, "admin");
  await page.goto(`/projects/${LOCK_SEED.a.slug}`);
  const item = page.locator("[data-project-notes] li", { hasText: text });
  page.once("dialog", (d) => d.accept());
  await item.getByRole("button", { name: /Delete/ }).click();
  await expect(page.locator("[data-project-notes]").getByText(text)).toHaveCount(0);
});
