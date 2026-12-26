import { expect, test } from "@playwright/test";
import { createConnection } from "../src/lib/pg-compat";
import { E2E_DATABASE_URL } from "../playwright.config";
import { signIn } from "./helpers";

async function setRole(email: string, role: "agent" | "admin") {
  const c = await createConnection(E2E_DATABASE_URL);
  try {
    await c.query("UPDATE users SET role = ? WHERE email = ?", [role, email]);
  } finally {
    await c.end();
  }
}

// QA regressions (desktop only: the file name contains "admin").
test.describe.configure({ mode: "serial" });

const ADMIN_ROUTES = [
  "/admin", "/admin/assets", "/admin/audit", "/admin/data-imports", "/admin/data-quality", "/admin/enquiries", "/admin/enrichment",
  "/admin/imports", "/admin/imports/1", "/admin/locations", "/admin/pipeline", "/admin/projects", "/admin/projects/1", "/admin/promoters",
  "/admin/promoters/1", "/admin/rera", "/admin/rera/P51800028086", "/admin/review", "/admin/users",
  // CRM (032)
  "/admin/leads", "/admin/leads/board", "/admin/leads/new", "/admin/leads/1", "/admin/buyers", "/admin/buyers/new", "/admin/buyers/1",
  "/admin/follow-ups", "/admin/site-visits", "/admin/negotiations", "/admin/closing", "/admin/agents", "/admin/reports", "/admin/notifications",
];

test("signed out: every admin page redirects to /login (never 500)", async ({ request }) => {
  for (const path of ADMIN_ROUTES) {
    const res = await request.get(path, { maxRedirects: 0 });
    expect(res.status(), path).toBe(307);
    expect(res.headers()["location"], path).toMatch(/\/login$/);
  }
  // The CSV export answers 404 (not a redirect, not a 500) when signed out.
  expect((await request.get("/admin/pipeline/export", { maxRedirects: 0 })).status()).toBe(404);
});

test("public pages and odd query strings never 500", async ({ request }) => {
  for (const path of ["/areas", "/developers?page=1e20", "/developers?page=1.01", "/developers?page=-4", "/?page=1e20", "/api/projects?page=1e20", "/compare?p=%00"]) {
    const res = await request.get(path);
    expect(res.status(), path).toBeLessThan(500);
  }
});

test("/areas lists districts and links to each district page", async ({ page }) => {
  await page.goto("/areas");
  await expect(page.getByRole("heading", { level: 1, name: "Areas" })).toBeVisible();
  await page.getByRole("link", { name: /^Thane/ }).first().click();
  await expect(page).toHaveURL(/\/areas\/thane$/);
});

test("an agent following the header Admin link lands on their own dashboard (was a 404)", async ({ page }) => {
  const email = `e2e-agent-${Date.now()}@example.test`;
  await signIn(page, email, { role: "agent" });
  await page.goto("/");
  await page.locator("[data-admin-link]").click();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  await expect(page.locator('[data-stat="My assigned leads"]')).toBeVisible();
  // The old enquiries page is an alias of the leads list.
  await page.goto("/admin/enquiries");
  await expect(page).toHaveURL(/\/admin\/leads$/);
});

test("signed in as admin: every admin page renders without a server error", async ({ page }) => {
  // A fresh account promoted to admin (exercises a role change on an existing session).
  const email = `e2e-admin2-${Date.now()}@example.test`;
  await signIn(page, email, { role: "agent" });
  await setRole(email, "admin");
  for (const path of [...ADMIN_ROUTES, "/admin/assets?page=1e20", "/admin/audit?page=1.5", "/admin/projects?page=-2", "/admin/review?page=1e20"]) {
    const res = await page.goto(path);
    // Unknown ids may 404; nothing may 500.
    expect(res?.status() ?? 0, path).toBeLessThan(500);
  }
});
