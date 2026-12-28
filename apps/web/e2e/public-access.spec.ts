import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { createConnection, type RowDataPacket } from "../src/lib/pg-compat";
import { E2E_DATABASE_URL } from "../playwright.config";
import { LOCK_SEED, seedLockProjects, signInAs, unpublishLockProjects } from "./helpers";

/**
 * Admin-controlled public access (plan §6 F11, acceptance 1–6). Changes go through the admin UI, so the server's rule
 * cache is invalidated by the save; every global change is reset at the end. E2E database only.
 */

test.describe.configure({ mode: "serial" });

const S = LOCK_SEED;
const A = `/projects/${S.a.slug}`;
const B = `/projects/${S.b.slug}`;
let aId = 0;

async function sql<T = RowDataPacket>(q: string, params: unknown[] = []): Promise<T[]> {
  const c = await createConnection(E2E_DATABASE_URL);
  try {
    return (await c.query(q, params))[0] as T[];
  } finally {
    await c.end();
  }
}

/** Anonymous HTML + RSC payload of a page (the `request` fixture carries no session cookie). */
async function anon(request: APIRequestContext, path: string) {
  const html = await (await request.get(path)).text();
  const rsc = await (await request.get(path, { headers: { RSC: "1" } })).text();
  return `${html}\n${rsc}`;
}

const item = (page: Page, key: string) => page.locator(`[data-access-item="${key}"]`);

async function setGlobal(page: Page, key: string, to: "public" | "locked" | "reset", sensitive = false) {
  await page.goto("/admin/public-access");
  const row = item(page, key);
  if (to === "reset") await row.getByRole("button", { name: /^Reset to default/ }).click();
  else if (to === "locked") await row.getByRole("button", { name: /^Lock/ }).click();
  else if (sensitive) {
    await row.getByRole("button", { name: /^Make public…/ }).click();
    await row.locator("[data-confirm-public]").getByRole("button", { name: "Yes, make public" }).click();
  } else await row.getByRole("button", { name: /^Make public/ }).click();
  await expect(row.getByRole("status")).toContainText(/is now|No change/, { timeout: 30_000 });
}

test.beforeAll(async () => {
  ({ aId } = await seedLockProjects());
});

test.afterAll(async () => {
  // Test data only: clear the forced non-lockable rows this spec wrote straight into the table.
  await sql("UPDATE public_access_rules SET is_public = NULL WHERE target_key LIKE 'fixed.%'");
  await unpublishLockProjects();
});

test("(1) with no rules the anonymous page keeps the default lock", async ({ request }) => {
  const body = await anon(request, A);
  for (const leak of [S.cts, S.din, S.street, S.pendingCase, "Overall risk band", "GeoCoordinates", 'id="m-land"']) expect(body).not.toContain(leak);
  expect(body).toContain(S.a.rera);
  expect(body).toContain("Locked");
});

test("(5) editors and agents get 404 on /admin/public-access; anonymous visitors are sent to sign in", async ({ page, request }) => {
  const res = await request.get("/admin/public-access", { maxRedirects: 0 });
  expect([302, 303, 307, 308]).toContain(res.status());
  expect(res.headers().location ?? "").toContain("/login");
  for (const role of ["editor", "agent"] as const) {
    await page.context().clearCookies();
    await signInAs(page, role);
    const r = await page.goto("/admin/public-access");
    expect(r?.status()).toBe(404);
  }
});

test("(2) admin unlocks Land & ownership globally, then locks it again", async ({ page, request }) => {
  await signInAs(page, "admin");
  await page.goto("/admin/public-access");
  await expect(page.getByRole("heading", { level: 1, name: "Public access" })).toBeVisible();
  await expect(item(page, "m-land").locator("[data-access-state]")).toHaveAttribute("data-access-state", "locked");

  await setGlobal(page, "m-land", "public");
  await expect(item(page, "m-land").locator("[data-access-state]")).toHaveAttribute("data-access-state", "public");
  let body = await anon(request, A);
  expect(body).toContain('id="m-land"');
  expect(body).toContain(S.cts);
  // Other modules stay locked, and pending complaints never show.
  expect(body).not.toContain(S.din);
  expect(body).not.toContain(S.pendingCase);

  await setGlobal(page, "m-land", "locked");
  body = await anon(request, A);
  expect(body).not.toContain(S.cts);
  expect(body).not.toContain('id="m-land"');

  await setGlobal(page, "m-land", "reset");
  await expect(item(page, "m-land")).toContainText("using the default");
});

test("(3) a per-project override locks the unit count on one project only", async ({ page, request }) => {
  const units = (n: number) => [n.toLocaleString("en-IN"), String(n)];
  await signInAs(page, "admin");
  await page.goto(`/admin/projects/${aId}#public-access`);
  const panel = page.locator("[data-public-access-panel]");
  await expect(panel).toContainText("No overrides");
  const add = panel.locator("[data-add-override]");
  await add.getByLabel("Section or field").selectOption("facts.units");
  await add.getByRole("radio", { name: "Locked" }).check();
  await add.getByRole("button", { name: "Add override" }).click();
  await expect(panel.locator('[data-override="facts.units"]')).toBeVisible({ timeout: 30_000 });

  const a = await anon(request, A);
  for (const u of units(S.a.units)) expect(a).not.toContain(u);
  expect(a).toContain("Locked: ");
  const b = await anon(request, B);
  expect(b).toContain(S.b.units.toLocaleString("en-IN"));

  // Staff still see it.
  await page.goto(A);
  await expect(page.locator("main > header")).toContainText(S.a.units.toLocaleString("en-IN"));

  // Back to "inherit global".
  await page.goto(`/admin/projects/${aId}#public-access`);
  await page.locator('[data-override="facts.units"]').getByRole("button", { name: /^Inherit global/ }).click();
  await expect(page.locator("[data-public-access-panel]")).toContainText("No overrides", { timeout: 30_000 });
  expect(await anon(request, A)).toContain(S.a.units.toLocaleString("en-IN"));
});

test("(4) non-lockable items stay team-only even when a rule is forced into the database", async ({ page, request }) => {
  await sql(
    `INSERT INTO public_access_rules (project_id, target_key, is_public) VALUES (NULL, 'fixed.pendingReview', 1), (?, 'fixed.pendingReview', 1)
     ON DUPLICATE KEY UPDATE is_public = 1 /*conflict: scope_id, target_key*/`, [aId],
  );
  await signInAs(page, "admin");
  // Unlocking Complaints (sensitive: confirm step) also refreshes the server's rule cache.
  await setGlobal(page, "m-complaints", "public", true);
  await expect(item(page, "fixed.pendingReview")).toContainText("Fixed: team only");
  await expect(item(page, "fixed.pendingReview").getByRole("button")).toHaveCount(0);

  const body = await anon(request, A);
  expect(body).toContain('id="m-complaints"');
  expect(body).toContain("data-hidden-pending");
  expect(body).not.toContain(S.pendingCase);

  await setGlobal(page, "m-complaints", "reset");
  expect(await anon(request, A)).not.toContain('id="m-complaints"');
});

test("(6) every change is audited with before and after", async () => {
  const rows = await sql<{ action: string; entity_id: string; diff_json: string; actor_id: number | null }>(
    "SELECT action, entity_id, diff_json, actor_id FROM audit_log WHERE action IN ('access.rule.set', 'access.rule.reset') ORDER BY id",
  );
  const land = rows.filter((r) => r.entity_id === "global:m-land");
  expect(land.map((r) => r.action)).toEqual(expect.arrayContaining(["access.rule.set", "access.rule.reset"]));
  expect(land.map((r) => JSON.parse(r.diff_json))).toEqual(expect.arrayContaining([
    expect.objectContaining({ before: "inherit", after: "public" }),
    expect.objectContaining({ before: "public", after: "locked" }),
    expect.objectContaining({ before: "locked", after: "default" }),
  ]));
  const units = rows.filter((r) => r.entity_id === `${aId}:facts.units`).map((r) => JSON.parse(r.diff_json));
  expect(units).toEqual(expect.arrayContaining([expect.objectContaining({ after: "locked" }), expect.objectContaining({ after: "inherit" })]));
  expect(rows.every((r) => r.actor_id != null)).toBe(true);
});
