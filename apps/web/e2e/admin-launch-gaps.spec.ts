import { expect, test } from "@playwright/test";
import { createConnection } from "../src/lib/pg-compat";
import { E2E_DATABASE_URL } from "../playwright.config";
import { signInAs } from "./helpers";

/**
 * High-severity gap fixes (2026-12-16): an admin adds a staff member with a temporary MPIN (no email needed), the new
 * agent signs in and is sent to choose their own MPIN; the launch checklist and the dashboard banner render.
 */
async function db<T>(sql: string, params: unknown[] = []): Promise<T> {
  const c = await createConnection(E2E_DATABASE_URL);
  try {
    return (await c.query(sql, params))[0] as T;
  } finally {
    await c.end();
  }
}

test("admin adds an agent with a temporary MPIN; the agent signs in and must change it", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const email = `e2e-staff-${Date.now().toString(36)}@example.test`;
  await signInAs(page, "admin");
  await page.goto("/admin/users");
  const section = page.locator("[data-add-staff]");
  await section.getByRole("button", { name: "Add staff member" }).click();
  await section.getByLabel("Full name").fill("Priya E2E Shah");
  await section.getByLabel("Email", { exact: true }).fill(email);
  // A weak MPIN is refused with a message next to the field.
  await section.getByLabel("Temporary MPIN (6 digits)", { exact: true }).fill("123456");
  await section.getByRole("button", { name: "Create account" }).click();
  await expect(section.getByText(/simple sequence/)).toBeVisible();
  await section.getByLabel("Temporary MPIN (6 digits)", { exact: true }).fill("582017");
  await section.getByRole("button", { name: "Create account" }).click();
  await expect(section.getByText(/Account created for Priya E2E Shah \(agent\)/)).toBeVisible();
  const [row] = await db<Array<{ role: string; must_change_mpin: number; full_name: string }>>(
    "SELECT role, must_change_mpin, full_name FROM users WHERE email = ?", [email],
  );
  expect(row).toMatchObject({ role: "agent", must_change_mpin: 1, full_name: "Priya E2E Shah" });

  // The same email again is refused.
  await section.getByLabel("Full name").fill("Duplicate");
  await section.getByLabel("Email", { exact: true }).fill(email);
  await section.getByLabel("Temporary MPIN (6 digits)", { exact: true }).fill("582017");
  await section.getByRole("button", { name: "Create account" }).click();
  await expect(section.getByText(/already exists/)).toBeVisible();

  // The new agent signs in with the temporary MPIN and lands on "choose your MPIN".
  const ctx = await browser.newContext();
  const agent = await ctx.newPage();
  await agent.goto("/login");
  await agent.getByRole("radio", { name: "Email" }).check({ force: true });
  await agent.locator("#mpin-identifier").fill(email);
  await agent.getByLabel("MPIN", { exact: true }).fill("582017");
  await agent.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(agent).toHaveURL(/\/account\/security\?required=1/, { timeout: 30_000 });
  await ctx.close();
});

test("launch checklist lists operations, company and security items; the dashboard links to it", async ({ page }) => {
  await signInAs(page, "admin");
  await page.goto("/admin/launch");
  await expect(page.getByRole("heading", { name: "Launch checklist" })).toBeVisible();
  for (const id of ["staff", "lead_emails", "jobs", "backup", "offsite", "smtp_ops", "db_user", "grievance_officer_name"]) {
    await expect(page.locator(`[data-check="${id}"]`)).toHaveCount(1);
  }
  // SMTP is deliberately unconfigured in E2E, so at least that item is open and the dashboard shows the banner.
  await expect(page.locator('[data-check="smtp_ops"]')).toHaveAttribute("data-done", "0");
  await page.goto("/admin");
  await page.locator("[data-launch-banner]").getByRole("link", { name: "Open launch checklist" }).click();
  await expect(page).toHaveURL(/\/admin\/launch$/);
});

test("agents cannot open the launch checklist", async ({ page }) => {
  await signInAs(page, "agent");
  const res = await page.goto("/admin/launch");
  expect(res?.status()).not.toBe(200);
});
