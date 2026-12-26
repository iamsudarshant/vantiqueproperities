import { expect, test } from "@playwright/test";
import { E2E_ROLE_EMAIL, ensureMpinUser, latestCodeFor } from "./helpers";
import { E2E_HEALTH_TOKEN } from "../playwright.config";

test("health endpoint reports database ok", async ({ request }) => {
  // Anonymous callers get only {status} (owner decision 13); detail needs an admin session or HEALTH_TOKEN.
  const anon = await request.get("/api/health");
  expect(anon.ok()).toBeTruthy();
  expect(await anon.json()).toEqual({ status: "ok" });
  const res = await request.get("/api/health", { headers: { Authorization: `Bearer ${E2E_HEALTH_TOKEN}` } });
  expect(res.ok()).toBeTruthy();
  const body = await res.json();
  expect(body.checks.database).toBe("ok");
  expect(Number(body.checks.migrations)).toBeGreaterThanOrEqual(4);
});

test("explore page renders the map, 2D/3D toggle and results panel", async ({ page, isMobile }) => {
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(page.getByRole("region", { name: /map of the mumbai/i })).toBeVisible();
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({ timeout: 30_000 });
  // Regression: MapLibre worker must load (it is served from /vendor/maplibre/).
  const worker = await page.request.get("/vendor/maplibre/maplibre-gl-worker.mjs");
  expect(worker.ok()).toBeTruthy();
  if (!isMobile) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByRole("complementary", { name: "Results" })).toBeVisible();
  }
  // 2D/3D toggle (free terrain + OSM building extrusions)
  await expect(page.locator('[data-map-ready="true"]')).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "3d" }).click();
  await expect(page.locator('[data-map-mode="3d"]')).toBeVisible();
  await expect(page.getByRole("button", { name: "3d" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "2d" }).click();
  await expect(page.locator('[data-map-mode="2d"]')).toBeVisible();
  await page.waitForTimeout(1500);
  expect(errors.filter((e) => /worker|maplibre/i.test(e))).toEqual([]);
});

test("map viewport can be shared via the URL", async ({ page }) => {
  await page.goto("/#map=15.6/18.9985/72.8255/-20/0");
  await expect(page.locator('[data-map-ready="true"]')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1000);
  expect(new URL(page.url()).hash).toMatch(/^#map=15\.6\/18\.99\d*\/72\.82\d*/);
});

test("email-code login is for staff only; staff sign in and sign out", async ({ page }, info) => {
  // A buyer / unknown email gets the same neutral message, but no code is created (staff-only sign-in, 2026-12-16).
  const stranger = `e2e+${info.project.name}-${Date.now()}@example.test`;
  await page.goto("/login?method=code");
  await page.getByLabel("Email").fill(stranger);
  await page.getByRole("button", { name: /email me a code/i }).click();
  await expect(page.getByText(/if this email belongs to a staff account/i)).toBeVisible();
  await page.waitForTimeout(1500);
  expect(latestCodeFor(stranger)).toBeNull();

  const email = E2E_ROLE_EMAIL.agent;
  await ensureMpinUser(email, "agent");
  await page.goto("/login?method=code");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: /email me a code/i }).click();
  await expect(page.getByText(/6-digit code/i).first()).toBeVisible();

  // Wrong code is rejected
  await page.getByLabel("6-digit code").fill("000000");
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page.getByText(/that code is invalid or has expired/i)).toBeVisible();

  await expect.poll(() => latestCodeFor(email), { timeout: 10_000 }).not.toBeNull();
  await page.getByLabel("6-digit code").fill(latestCodeFor(email)!);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).toHaveURL(/\/admin$/);

  await page.goto("/account/security");
  await expect(page.getByRole("main").getByText(/Signed in as/)).toBeVisible();
  await page.getByRole("button", { name: /sign out/i }).click();
  // Home page; the map may append its #map= viewport hash.
  await expect(page).toHaveURL(/localhost:\d+\/(#.*)?$/);
  await page.goto("/admin");
  await expect(page).not.toHaveURL(/\/admin$/);
});
