import { expect, test } from "@playwright/test";
import path from "node:path";
import { createConnection, type RowDataPacket } from "../src/lib/pg-compat";
import { E2E_ADMIN_EMAIL, E2E_DATABASE_URL } from "../playwright.config";
import { signIn } from "./helpers";

// Fixture = 7 rows copied verbatim from the AskRera CSV (6 in MMR scope, 1 outside).
const FIXTURE = path.join(__dirname, "fixtures", "askrera-sample.csv");

test.describe.configure({ mode: "serial" });

test("visitors and non-admin staff cannot see admin-only pages", async ({ page }) => {
  // Visitors: no Admin link, and no admin page content.
  await page.goto("/");
  await expect(page.locator("[data-admin-link]")).toHaveCount(0);
  await page.goto("/admin/imports");
  await expect(page.getByRole("heading", { name: /registry import/i })).toHaveCount(0);
  // An agent has the admin area but not the admin-only import page (404).
  await signIn(page, `e2e-agent-${Date.now()}@example.test`, { role: "agent" });
  const res = await page.goto("/admin/imports");
  expect(res?.status()).toBe(404);
});

test("admin uploads, dry-runs and publishes a registry import", async ({ page }) => {
  await signIn(page, E2E_ADMIN_EMAIL);
  await page.getByRole("link", { name: "Admin", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();

  await page.goto("/admin/imports");
  await page.getByLabel(/registry csv/i).setInputFiles(FIXTURE);
  await page.getByRole("button", { name: /upload & dry run/i }).click();

  await expect(page).toHaveURL(/\/admin\/imports\/\d+$/);
  await expect(page.getByText(/dry run/i).first()).toBeVisible();
  const stat = (label: string) => page.locator(`[data-stat="${label}"] p.text-2xl`);
  await expect(stat("In MMR scope")).toHaveText("6");
  await expect(stat("New registrations")).toHaveText("6");
  await expect(stat("Invalid rows")).toHaveText("0");

  await page.getByRole("button", { name: /publish import/i }).click();
  // The page re-renders in its published state with the publish result table.
  await expect(page.getByRole("table", { name: "Publish result" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: /publish import/i })).toHaveCount(0);

  // Dashboard totals cover the whole table, so compare with the DB rather than a fixed number (other specs may seed
  // rows into the shared E2E database); the import's own contribution (6) is asserted above.
  const conn = await createConnection(E2E_DATABASE_URL);
  const [[t]] = await conn.query<RowDataPacket[]>(
    `SELECT (SELECT COUNT(*) FROM rera_registrations) regs,
            (SELECT COUNT(*) FROM projects WHERE location_status <> 'pending') mapped,
            (SELECT COUNT(*) FROM projects WHERE location_status = 'pending') pending`,
  );
  await conn.end();
  expect(Number(t.regs)).toBeGreaterThanOrEqual(6);
  expect(Number(t.pending)).toBeGreaterThanOrEqual(6);
  await page.goto("/admin");
  await expect(stat("RERA registrations")).toHaveText(Number(t.regs).toLocaleString("en-IN"));
  await expect(stat("On the map")).toHaveText(Number(t.mapped).toLocaleString("en-IN"));
  await expect(stat("Location pending")).toHaveText(Number(t.pending).toLocaleString("en-IN"));

  await page.goto("/admin/data-quality");
  await page.getByRole("link", { name: /very large unit count/i }).click();
  await expect(page.getByRole("cell", { name: "P52000045446" })).toBeVisible();

  // The public explore page reflects the import honestly. Default filter = every status (filters.ts, 2026-11-17),
  // so all 6 imported projects are listed, none pinned yet.
  await page.goto("/");
  await expect(page.getByRole("complementary", { name: "Results" }).getByText(/\b0 on the map \u00b7 6 location pending/)).toBeVisible();
});

test("re-uploading the same file is detected", async ({ page }) => {
  await signIn(page, E2E_ADMIN_EMAIL);
  await page.goto("/admin/imports");
  await page.getByLabel(/registry csv/i).setInputFiles(FIXTURE);
  await page.getByRole("button", { name: /upload & dry run/i }).click();
  await expect(page.getByText(/already been published/i)).toBeVisible();
});
