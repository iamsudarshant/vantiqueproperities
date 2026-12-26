import { expect, test, type Browser, type Page } from "@playwright/test";
import { createConnection, type RowDataPacket } from "../src/lib/pg-compat";
import { E2E_DATABASE_URL } from "../playwright.config";
import { LOCK_SEED, seedLockProjects, signInAs, unpublishLockProjects } from "./helpers";

/**
 * Visitors & leads on /admin/projects/[id] (owner request 2026-11-24, migration 038):
 *  - an anonymous visit of the public project page sends one beacon and increments views (+ unique once per day);
 *  - a link-preview crawler UA and a cross-site POST are not counted; staff pages send no beacon and a staff POST
 *    is refused;
 *  - an admin sees the counts, adds a lead for the project from the section and moves its stage inline;
 *  - an agent sees the section without the "Add lead" form and without other people's leads.
 * Uses the rbac lock fixture project (seedLockProjects) and takes it off the public site afterwards.
 */
test.describe.configure({ mode: "serial" });
test.skip(({ isMobile }) => isMobile, "Desktop only (admin forms).");

const RUN = Date.now();
const LEAD_NAME = `E2E Audience Lead ${RUN}`;
const LEAD_PHONE = `98${String(RUN).slice(-8)}`;
const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const PREVIEW_UA = "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)";
const SLUG = LOCK_SEED.a.slug;

async function sql<T = RowDataPacket[]>(q: string, params: unknown[] = []): Promise<T> {
  const c = await createConnection(E2E_DATABASE_URL);
  try {
    const [rows] = await c.query(q, params);
    return rows as T;
  } finally {
    await c.end();
  }
}

let projectId: number;
const counts = async () => {
  const [r] = await sql<{ views: number | null; uniq: number | null }[]>(
    "SELECT SUM(views) views, SUM(unique_visitors) uniq FROM project_view_daily WHERE project_id = ?", [projectId],
  );
  return { views: Number(r?.views ?? 0), unique: Number(r?.uniq ?? 0) };
};

/** Opens the public page in a fresh browser context with `ua` and returns the beacon's JSON answer. */
async function visit(browser: Browser, baseURL: string | undefined, ua: string) {
  const ctx = await browser.newContext({ userAgent: ua, baseURL });
  // The visitor accepted analytics cookies (cookie banner); without it a view is counted in the aggregate only.
  await ctx.addCookies([{ name: "vp_consent", value: "v1.a1.p0", url: baseURL ?? "http://localhost:3000" }]);
  const page = await ctx.newPage();
  const beacon = page.waitForResponse((r) => r.url().includes("/api/track/project-view") && r.request().method() === "POST", { timeout: 20_000 });
  await page.goto(`/projects/${SLUG}`);
  const body = (await (await beacon).json()) as { counted: boolean; reason?: string };
  return { ctx, page, body };
}

test.beforeAll(async () => {
  ({ aId: projectId } = await seedLockProjects());
});

test.afterAll(async () => {
  await unpublishLockProjects();
});

test("an anonymous visit counts a view and a daily-unique visitor; a reload counts a view only", async ({ browser, baseURL }) => {
  const before = await counts();
  const { ctx, page, body } = await visit(browser, baseURL, BROWSER_UA);
  expect(body).toEqual({ counted: true, reason: "unique" });
  await expect.poll(counts).toEqual({ views: before.views + 1, unique: before.unique + 1 });

  const again = page.waitForResponse((r) => r.url().includes("/api/track/project-view"));
  await page.reload();
  expect(await (await again).json()).toEqual({ counted: true, reason: "repeat" });
  await expect.poll(counts).toEqual({ views: before.views + 2, unique: before.unique + 1 });
  await ctx.close();
});

test("a crawler / link-preview UA and a cross-site POST are not counted", async ({ browser, baseURL, request }) => {
  const before = await counts();
  const { ctx, body } = await visit(browser, baseURL, PREVIEW_UA);
  expect(body).toEqual({ counted: false, reason: "bot" });
  await ctx.close();

  const res = await request.post("/api/track/project-view", {
    headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site", "user-agent": BROWSER_UA },
    form: { p: String(projectId) },
  });
  expect(await res.json()).toEqual({ counted: false, reason: "cross_site" });
  expect(await counts()).toEqual(before);
});

test("staff never send a beacon, and a staff POST is refused", async ({ page }) => {
  await signInAs(page, "agent");
  const before = await counts();
  const beacons: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/track/project-view")) beacons.push(r.url());
  });
  await page.goto(`/projects/${SLUG}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.waitForTimeout(2_000);
  expect(beacons).toEqual([]);
  const res = await page.request.post("/api/track/project-view", {
    headers: { origin: new URL(page.url()).origin, "sec-fetch-site": "same-origin", "user-agent": BROWSER_UA },
    form: { p: String(projectId) },
  });
  expect(await res.json()).toEqual({ counted: false, reason: "staff" });
  expect(await counts()).toEqual(before);
});

const section = (page: Page) => page.locator("#audience");

test("admin sees the counts, adds a lead for the project and moves its stage", async ({ page }) => {
  await signInAs(page, "admin", `/admin/projects/${projectId}`);
  const s = section(page);
  await expect(s.getByRole("heading", { name: "Visitors & leads" })).toBeVisible();
  await expect(s.getByText(/counted from when this feature was deployed/)).toBeVisible();
  const views7 = Number((await s.locator('[data-stat="Views, 7 days"] p.text-2xl').innerText()).replace(/\D/g, ""));
  expect(views7).toBeGreaterThanOrEqual(2);
  await expect(s.locator('[data-trend="daily"]')).toBeVisible();

  // Add lead
  await s.locator("[data-add-lead] summary").click();
  const form = s.getByRole("form", { name: "Add lead for this project" });
  await form.getByLabel("Name").fill(LEAD_NAME);
  await form.getByLabel("Phone").fill(LEAD_PHONE);
  await form.getByLabel("Source").selectOption("walk_in");
  await form.getByLabel("Starting stage").selectOption("contacted");
  await form.getByLabel("Note").fill("E2E walk-in at the site office");
  await form.getByRole("button", { name: "Add lead" }).click();
  await expect(form.getByText(/added in Contacted/)).toBeVisible({ timeout: 20_000 });

  const [lead] = await sql<{ id: number; stage: string; project_id: number; lead_source: string }[]>(
    "SELECT id, stage, project_id, lead_source FROM enquiries WHERE name = ? ORDER BY id DESC LIMIT 1", [LEAD_NAME],
  );
  expect(lead).toMatchObject({ stage: "contacted", project_id: projectId, lead_source: "walk_in" });

  // The new lead is in the recent-leads table; move it to Follow-up inline.
  await page.reload();
  const row = s.locator(`[data-lead-row="${lead.id}"]`);
  await expect(row).toContainText(LEAD_NAME);
  await expect(row).toContainText("Contacted");
  await s.locator(`[data-lead-update="${lead.id}"] summary`).click();
  const move = s.getByRole("form", { name: `Move lead ${lead.id}` });
  await move.getByLabel("Move to").selectOption("follow_up");
  await move.getByRole("button", { name: "Move" }).click();
  await expect(move.getByText("Moved to Follow-up.")).toBeVisible({ timeout: 20_000 });
  await expect.poll(async () => (await sql<{ stage: string }[]>("SELECT stage FROM enquiries WHERE id = ?", [lead.id]))[0].stage).toBe("follow_up");

  await page.reload();
  await expect(s.locator(`[data-lead-row="${lead.id}"]`)).toContainText("Follow-up");
});

test("an agent sees the section without Add lead and without other people's leads", async ({ page }) => {
  await signInAs(page, "agent", `/admin/projects/${projectId}`);
  const s = section(page);
  await expect(s.getByRole("heading", { name: "Visitors & leads" })).toBeVisible();
  await expect(s.getByText("Lead figures below count only the leads assigned to you.")).toBeVisible();
  await expect(s.locator("[data-add-lead]")).toHaveCount(0);
  await expect(s.getByText(LEAD_NAME)).toHaveCount(0);
  // Agents edit the field sections (details, location, contacts, …; owner decision 2026-12-16) but not the
  // editor-only parts of the project page.
  await expect(page.locator("#details")).toHaveCount(1);
  for (const editorOnly of ["#registrations", "#legal", "#land"]) await expect(page.locator(editorOnly)).toHaveCount(0);
});
