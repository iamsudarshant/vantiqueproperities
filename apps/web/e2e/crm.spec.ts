import { expect, test, type Page } from "@playwright/test";
import { createConnection, type ResultSetHeader, type RowDataPacket } from "../src/lib/pg-compat";
import { E2E_ADMIN_EMAIL, E2E_DATABASE_URL } from "../playwright.config";
import { ensureMpinUser, signIn } from "./helpers";

/**
 * Sales CRM (plan F3/F4, acceptance "crm" 5–6):
 *  - Kanban: a native drag and the "Move to…" select both persist after a reload; Won asks for confirmation;
 *    a move rejected by the server (stale stage) puts the card back and says why.
 *  - An agent sees only their own leads, gets 404 for anyone else's, and has no Agents / Reports / Users nav items.
 *  - /admin/enquiries redirects to /admin/leads (query preserved); the CRM JSON API is a 404 without a session.
 * Leads are seeded straight into the disposable E2E database (the live DB has no agents; risk list, plan §5).
 */
test.describe.configure({ mode: "serial" });
test.skip(({ isMobile }) => isMobile, "Desktop only: the board is exercised with a mouse drag.");

const RUN = Date.now();
const AGENT_A = `e2e-crm-agent-a-${RUN}@example.test`;
const AGENT_B = `e2e-crm-agent-b-${RUN}@example.test`;

async function sql<T = RowDataPacket[]>(q: string, params: unknown[] = []): Promise<T> {
  const c = await createConnection(E2E_DATABASE_URL);
  try {
    const [rows] = await c.query(q, params);
    return rows as T;
  } finally {
    await c.end();
  }
}

async function userId(email: string): Promise<number> {
  const [u] = await sql<{ id: number }[]>("SELECT id FROM users WHERE email = ?", [email]);
  return Number(u.id);
}

async function seedLead(name: string, opts: { assignedTo?: number | null; stage?: string; status?: string } = {}): Promise<number> {
  const res = await sql<ResultSetHeader>(
    `INSERT INTO enquiries (name, phone, enquiry_type, consent, status, stage, stage_changed_at, lead_source, assigned_to)
     VALUES (?, ?, 'general', 1, ?, ?, UTC_TIMESTAMP(), 'walk_in', ?)`,
    [name, `+9198${String(RUN).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`, opts.status ?? "new", opts.stage ?? "new_lead", opts.assignedTo ?? null],
  );
  const id = Number(res.insertId);
  await sql("INSERT INTO lead_stage_history (enquiry_id, from_stage, to_stage, reason) VALUES (?, NULL, ?, 'e2e seed')", [id, opts.stage ?? "new_lead"]);
  return id;
}

const stageOf = async (id: number) => (await sql<{ stage: string; status: string }[]>("SELECT stage, status FROM enquiries WHERE id = ?", [id]))[0];
const card = (page: Page, id: number) => page.locator(`[data-lead="${id}"]`);
const column = (page: Page, stage: string) => page.locator(`[data-stage="${stage}"]`);

let leadA: number;
let leadB: number;
let boardLead: number;

test("setup: two agents with one lead each, and an unassigned lead", async () => {
  // Create both agent accounts with the test MPIN (signing in twice on one page would redirect the second /login).
  await ensureMpinUser(AGENT_A, "agent");
  await ensureMpinUser(AGENT_B, "agent");
  leadA = await seedLead(`E2E CRM Lead A ${RUN}`, { assignedTo: await userId(AGENT_A) });
  leadB = await seedLead(`E2E CRM Lead B ${RUN}`, { assignedTo: await userId(AGENT_B) });
  boardLead = await seedLead(`E2E CRM Board ${RUN}`);
  expect(leadA && leadB && boardLead).toBeTruthy();
});

test("admin: drag a card to another column; the move persists after a reload", async ({ page }) => {
  await signIn(page, E2E_ADMIN_EMAIL);
  await page.goto(`/admin/leads/board?q=${encodeURIComponent(`E2E CRM Board ${RUN}`)}`);
  await expect(card(page, boardLead)).toBeVisible();
  await expect(column(page, "new_lead").locator(`[data-lead="${boardLead}"]`)).toBeVisible();

  await card(page, boardLead).dragTo(column(page, "contacted"));
  await expect(page.locator("[data-board-message]")).toContainText("moved to Contacted");
  await expect.poll(async () => (await stageOf(boardLead)).stage).toBe("contacted");

  await page.reload();
  await expect(column(page, "contacted").locator(`[data-lead="${boardLead}"]`)).toBeVisible();
  const [h] = await sql<{ from_stage: string; to_stage: string; actor_id: number | null }[]>(
    "SELECT from_stage, to_stage, actor_id FROM lead_stage_history WHERE enquiry_id = ? ORDER BY id DESC LIMIT 1", [boardLead],
  );
  expect(h).toMatchObject({ from_stage: "new_lead", to_stage: "contacted" });
  expect(h.actor_id).not.toBeNull();
});

test("admin: the Move to… select works without dragging and persists; Won asks for confirmation", async ({ page }) => {
  await signIn(page, E2E_ADMIN_EMAIL);
  await page.goto(`/admin/leads/board?q=${encodeURIComponent(`E2E CRM Board ${RUN}`)}`);
  await card(page, boardLead).getByLabel(`Move lead #${boardLead} to`).selectOption("site_visit");
  await expect(page.locator("[data-board-message]")).toContainText("moved to Site visit scheduled");
  await page.reload();
  await expect(column(page, "site_visit").locator(`[data-lead="${boardLead}"]`)).toBeVisible();
  expect(await stageOf(boardLead)).toEqual({ stage: "site_visit", status: "visit" });

  // Back one stage is allowed (follow_up); back two or more (contacted, new_lead) is not offered from site_visit.
  const options = await card(page, boardLead).getByLabel(`Move lead #${boardLead} to`).locator("option").allTextContents();
  expect(options).not.toContain("New lead");
  expect(options).not.toContain("Contacted");
  expect(options).toContain("Follow-up");

  await card(page, boardLead).getByLabel(`Move lead #${boardLead} to`).selectOption("won");
  const dialog = page.getByRole("dialog", { name: "Mark this lead as won?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Mark as won" }).click();
  await expect(page.locator("[data-board-message]")).toContainText("moved to Won");
  await page.reload();
  await expect(column(page, "won").locator(`[data-lead="${boardLead}"]`)).toBeVisible();
  expect((await stageOf(boardLead)).stage).toBe("won");
});

test("a move rejected by the server restores the card and explains why", async ({ page }) => {
  const id = await seedLead(`E2E CRM Stale ${RUN}`);
  await signIn(page, E2E_ADMIN_EMAIL);
  await page.goto(`/admin/leads/board?q=${encodeURIComponent(`E2E CRM Stale ${RUN}`)}`);
  await expect(column(page, "new_lead").locator(`[data-lead="${id}"]`)).toBeVisible();
  // Someone else moves the lead after this board was loaded.
  await sql("UPDATE enquiries SET stage = 'follow_up', status = 'qualified' WHERE id = ?", [id]);
  await card(page, id).getByLabel(`Move lead #${id} to`).selectOption("contacted");
  await expect(page.locator("[data-board-message]")).toContainText("moved to another stage by someone else");
  // The optimistic move was rolled back: the card is back in its original column and the DB is unchanged.
  await expect(column(page, "new_lead").locator(`[data-lead="${id}"]`)).toBeVisible();
  await expect(column(page, "contacted").locator(`[data-lead="${id}"]`)).toHaveCount(0);
  expect((await stageOf(id)).stage).toBe("follow_up");
});

test("an agent sees only their own leads and no Agents, Reports or Users", async ({ page }) => {
  await signIn(page, AGENT_A);
  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  await expect(page.locator('[data-stat="My assigned leads"]')).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Admin" });
  await expect(nav.getByRole("link", { name: "Leads", exact: true })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Kanban board" })).toBeVisible();
  for (const hidden of ["Sales agents", "Reports & analytics", "Users", "Security", "Public access"]) {
    await expect(nav.getByRole("link", { name: hidden, exact: true })).toHaveCount(0);
  }

  await page.goto("/admin/leads");
  await expect(page.locator(`[data-lead-row="${leadA}"]`)).toBeVisible();
  await expect(page.locator(`[data-lead-row="${leadB}"]`)).toHaveCount(0);
  await expect(page.locator(`[data-lead-row="${boardLead}"]`)).toHaveCount(0);

  await page.goto("/admin/leads/board");
  await expect(card(page, leadA)).toBeVisible();
  await expect(card(page, leadB)).toHaveCount(0);

  // Someone else's lead, and the editor/admin-only pages, are 404 for an agent.
  for (const path of [`/admin/leads/${leadB}`, "/admin/agents", "/admin/reports", "/admin/users", "/admin/leads/new", "/admin/buyers/new"]) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(404);
  }

  // The JSON API is scoped the same way.
  const api = await page.request.get("/api/admin/crm/leads");
  expect(api.status()).toBe(200);
  const ids = ((await api.json()) as { leads: { id: number }[] }).leads.map((l) => l.id);
  expect(ids).toContain(leadA);
  expect(ids).not.toContain(leadB);
  const metrics = await page.request.get("/api/admin/crm/metrics");
  expect(((await metrics.json()) as { scope: string }).scope).toBe("own");

  // The agent can work their own lead from its page.
  await page.goto(`/admin/leads/${leadA}`);
  await page.getByLabel(`Stage of lead ${leadA}`).selectOption("contacted");
  await page.getByRole("form", { name: "Move lead" }).getByRole("button", { name: "Move" }).click();
  await expect(page.getByRole("form", { name: "Move lead" }).getByRole("status")).toContainText("Moved to Contacted");
  expect((await stageOf(leadA)).stage).toBe("contacted");
  // No assignment control for agents.
  await expect(page.getByLabel(`Assignee of lead ${leadA}`)).toHaveCount(0);
});

test("/admin/enquiries redirects to /admin/leads and keeps the filters", async ({ page }) => {
  await signIn(page, E2E_ADMIN_EMAIL);
  await page.goto("/admin/enquiries?status=new&q=E2E");
  await expect(page).toHaveURL(/\/admin\/leads\?segment=new&q=E2E$/);
  await expect(page.getByRole("heading", { name: "Leads" })).toBeVisible();
});

test("the CRM API is not advertised without a session", async ({ request }) => {
  for (const path of ["/api/admin/crm/metrics", "/api/admin/crm/leads"]) {
    const res = await request.get(path);
    expect(res.status(), path).toBe(404);
  }
});

test("admin dashboard shows CRM cards that link to filtered lists", async ({ page }) => {
  await signIn(page, E2E_ADMIN_EMAIL);
  await page.goto("/admin");
  for (const label of ["Total projects", "Published projects", "Draft projects", "Buyers", "Leads", "New leads", "Active leads", "Follow-ups due",
    "Site visits scheduled", "Negotiations", "Successful closures", "Lost leads"]) {
    await expect(page.locator(`[data-stat="${label}"]`), label).toBeVisible();
  }
  const [{ n }] = await sql<{ n: number }[]>("SELECT COUNT(*) n FROM enquiries WHERE deleted_at IS NULL AND stage = 'won'");
  await expect(page.locator('[data-stat="Successful closures"] p.text-2xl')).toHaveText(Number(n).toLocaleString("en-IN"));
  await page.locator('[data-stat="New leads"]').click();
  await expect(page).toHaveURL(/\/admin\/leads\?segment=new$/);
  // Nav: CRM group present, Security and Public access entries for admins (contracts C3, C13).
  const nav = page.getByRole("navigation", { name: "Admin" });
  for (const label of ["Buyers", "Kanban board", "Sales agents", "Reports & analytics", "Notifications", "Security", "Public access"]) {
    // Prefix match: Notifications may carry an unread badge ("Notifications 3 unread").
    // (The labels contain no regex metacharacters.)
    await expect(nav.getByRole("link", { name: new RegExp(`^${label}`) }).first(), label).toBeVisible();
  }
});
