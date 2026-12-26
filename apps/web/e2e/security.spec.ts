import { expect, test, type APIRequestContext, type TestInfo } from "@playwright/test";
import { createConnection } from "../src/lib/pg-compat";
import { E2E_ADMIN_EMAIL, E2E_DATABASE_URL } from "../playwright.config";
import { E2E_ROLE_EMAIL, signIn } from "./helpers";

/**
 * Security & anti-scraping (docs/PRODUCTION_READY_PLAN.md F8, security acceptance checks).
 *
 * Runs against the E2E server (no TRUSTED_PROXY, RATE_LIMIT_MULTIPLIER=50). With no trusted proxy, Next.js passes a
 * client-sent single X-Forwarded-For through unchanged (documented residual risk), which these tests use on purpose
 * to put each scenario in its own documentation-range address (203.0.113.0/24, RFC 5737). That keeps blocks and
 * exhausted budgets away from 127.0.0.1/::1, which every other spec shares. Test data lives in the E2E database only.
 *
 * Auto-blocking is ON (migration 036, owner decision 2026-11-24). The lifecycle tests lower `risk_block_score` to 40
 * in the E2E database (3 scanner probes = 45) and restore it afterwards; `auto_block_loopback` (test-only) stays 0,
 * and one test checks that loopback reaching the threshold is logged, never blocked. Each Playwright project gets
 * its own lifecycle address, so the desktop and mobile runs do not share incidents.
 */

test.describe.configure({ mode: "serial" });

const GOOGLEBOT = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";
const BLOCKED_IP = "203.0.113.66";
/** Per Playwright project: the card-id budget lasts 10 min, so a mobile run right after desktop must not inherit it. */
const enumIp = (info: TestInfo) => (info.project.name === "mobile" ? "203.0.113.98" : "203.0.113.99");
const UI_BLOCK_IP = "203.0.113.77";
/** Per-project address for the auto-block lifecycle (desktop and mobile both run this spec). */
const lifeIp = (info: TestInfo) => (info.project.name === "mobile" ? "203.0.113.121" : "203.0.113.120");
let savedBlockScore: string | null = null;

async function db<T = unknown>(sql: string, params: unknown[] = []): Promise<T> {
  const c = await createConnection(E2E_DATABASE_URL);
  try {
    const [rows] = await c.query(sql, params);
    return rows as T;
  } finally {
    await c.end();
  }
}

/** The proxy reloads its block list every 30 s: poll until the expected status shows up. */
async function pollStatus(request: APIRequestContext, path: string, headers: Record<string, string>, want: number, timeout = 60_000) {
  await expect
    .poll(async () => (await request.get(path, { headers, maxRedirects: 0 })).status(), { timeout, intervals: [1000, 2000, 5000] })
    .toBe(want);
}

test.afterAll(async () => {
  // Revoke (never delete) anything this spec created that is still active, and restore the threshold.
  await db("UPDATE ip_blocks SET revoked_at = UTC_TIMESTAMP() WHERE ip_or_cidr IN (?) AND revoked_at IS NULL", [[BLOCKED_IP, UI_BLOCK_IP, "203.0.113.120", "203.0.113.121"]]).catch(() => {});
  if (savedBlockScore != null) await db("UPDATE security_settings SET v = ? WHERE k = 'risk_block_score'", [savedBlockScore]).catch(() => {});
});

test("a Googlebot user-agent from loopback gets 200, never 403", async ({ request }) => {
  for (const path of ["/projects", "/"]) {
    const res = await request.get(path, { headers: { "User-Agent": GOOGLEBOT } });
    expect(res.status(), path).toBe(200);
  }
});

test("static assets and crawler files are never rate-limited or blocked", async ({ request }) => {
  const statuses = await Promise.all(Array.from({ length: 60 }, () => request.get("/robots.txt").then((r) => r.status())));
  expect(statuses.every((s) => s === 200)).toBe(true);
  const worker = await request.get("/vendor/maplibre/maplibre-gl-worker.mjs");
  expect(worker.status()).toBe(200);
  const robots = await request.get("/robots.txt");
  expect(robots.headers()["x-robots-tag"]).toBeUndefined();
  for (const p of ["/sitemap.xml", "/llms.txt"]) {
    const r = await request.get(p);
    if (r.status() === 200) expect(r.headers()["x-robots-tag"], p).toBeUndefined();
  }
});

test("hardened headers: private pages are noindex + no-store, health is minimal", async ({ request }) => {
  for (const path of ["/admin", "/login", "/account"]) {
    const res = await request.get(path, { maxRedirects: 0 });
    const h = res.headers();
    expect(h["x-robots-tag"], path).toContain("noindex");
    expect(h["cache-control"], path).toContain("no-store");
  }
  const home = await request.get("/");
  expect(home.headers()["cross-origin-opener-policy"]).toBe("same-origin");
  expect(home.headers()["cross-origin-resource-policy"]).toBe("same-site");
  expect(home.headers()["x-permitted-cross-domain-policies"]).toBe("none");
  expect(home.headers()["x-robots-tag"]).toBeUndefined();
  expect(home.headers()["strict-transport-security"] ?? "").not.toContain("preload");

  const api = await request.get("/api/projects/facets");
  expect(api.headers()["x-robots-tag"]).toContain("noindex");

  const health = await request.get("/api/health");
  expect(health.status()).toBe(200);
  expect(await health.json()).toEqual({ status: "ok" });
});

test("a blocked address gets 403 on pages and APIs; static files and other addresses are unaffected", async ({ request }) => {
  await db(
    "INSERT INTO ip_blocks (ip_or_cidr, kind, reason, source, expires_at) VALUES (?, 'block', 'e2e security.spec', 'manual', UTC_TIMESTAMP() + INTERVAL 10 MINUTE)",
    [BLOCKED_IP],
  );
  const as = { "X-Forwarded-For": BLOCKED_IP };
  await pollStatus(request, "/projects", as, 403);
  expect((await request.get("/api/projects/facets", { headers: as })).status()).toBe(403);
  // Prepending a fake address does not escape the block: only the last (socket-side) entry counts.
  expect((await request.get("/projects", { headers: { "X-Forwarded-For": `198.51.100.1, ${BLOCKED_IP}` } })).status()).toBe(403);
  // Exempt paths stay reachable for the blocked address.
  expect((await request.get("/robots.txt", { headers: as })).status()).toBe(200);
  expect((await request.get("/api/health", { headers: as })).status()).toBe(200);
  // Everyone else is fine.
  expect((await request.get("/projects")).status()).toBe(200);
  await expect
    .poll(async () => Number((await db<Array<{ n: number }>>("SELECT COUNT(*) n FROM security_events WHERE event = 'block.denied' AND created_at > UTC_TIMESTAMP() - INTERVAL 10 MINUTE"))[0].n), { timeout: 15_000 })
    .toBeGreaterThan(0);

  // Unblock = revoke (rows are never deleted); access returns after the reload.
  await db("UPDATE ip_blocks SET revoked_at = UTC_TIMESTAMP() WHERE ip_or_cidr = ? AND revoked_at IS NULL", [BLOCKED_IP]);
  await pollStatus(request, "/projects", as, 200);
});

test("card enumeration hits the id budget: 429 plus security events", async ({ request }, info) => {
  const ENUM_IP = enumIp(info);
  const as = { "X-Forwarded-For": ENUM_IP };
  // 100 non-existent ids per call (cheap empty lookups). Budget: 1500 ids / 10 min x RATE_LIMIT_MULTIPLIER (50).
  const ids = (start: number) => Array.from({ length: 100 }, (_, i) => 900_000_000 + start * 100 + i).join(",");
  let first429 = -1;
  for (let i = 0; i < 900 && first429 < 0; i++) {
    const res = await request.get(`/api/projects/map/cards?ids=${ids(i)}`, { headers: as });
    if (res.status() === 429) {
      first429 = i;
      expect(Number(res.headers()["retry-after"])).toBeGreaterThan(0);
      expect(await res.json()).toEqual({ error: "Too many requests" });
    } else expect(res.status()).toBe(200);
  }
  expect(first429).toBeGreaterThan(0);
  await expect
    .poll(async () => Number((await db<Array<{ n: number }>>("SELECT COUNT(*) n FROM security_events WHERE event = 'bot.enumeration' AND created_at > UTC_TIMESTAMP() - INTERVAL 10 MINUTE"))[0].n), { timeout: 15_000 })
    .toBeGreaterThan(0);
  // One enumeration episode (30) plus one strike stays below the default block score (80): no automatic block.
  const [auto] = await db<Array<{ n: number }>>("SELECT COUNT(*) n FROM ip_blocks WHERE ip_or_cidr = ? AND source = 'auto'", [ENUM_IP]);
  expect(Number(auto.n)).toBe(0);
  // Another address is unaffected.
  expect((await request.get(`/api/projects/map/cards?ids=${ids(0)}`)).status()).toBe(200);
});

/* ---------- Auto-block lifecycle (decision 3, 2026-11-24) ---------- */

const SCANNER_UA = "Mozilla/5.0 (X11; Linux x86_64) e2e-scanner/1.0";

/** risk_block_score 40 in the E2E DB (restored in afterAll). The app's settings cache reloads within 60 s. */
async function lowerBlockScore() {
  if (savedBlockScore == null) {
    const [r] = await db<Array<{ v: string }>>("SELECT v FROM security_settings WHERE k = 'risk_block_score'");
    savedBlockScore = r?.v && r.v !== "40" ? r.v : "80";
  }
  await db("INSERT INTO security_settings (k, v) VALUES ('risk_block_score', '40') ON DUPLICATE KEY UPDATE v = '40'");
}

/** Scanner probes from `ip` until the address is blocked (3 probes = 45 >= 40 once the new threshold is loaded). */
async function offendUntilBlocked(request: APIRequestContext, ip: string) {
  const as = { "X-Forwarded-For": ip, "User-Agent": SCANNER_UA };
  await expect
    .poll(
      async () => {
        await request.get("/wp-login.php", { headers: as, maxRedirects: 0 });
        return (await request.get("/projects", { headers: as, maxRedirects: 0 })).status();
      },
      { timeout: 120_000, intervals: [1000, 2000, 3000] },
    )
    .toBe(403);
}

type IncidentRow = { id: number; block_id: number; repeat_number: number; request_count: number; paths_json: string; user_agents_json: string; network: string; mins: number };
const incidentsOf = (ip: string) =>
  db<IncidentRow[]>(
    `SELECT id, block_id, repeat_number, request_count, paths_json, user_agents_json, network, TIMESTAMPDIFF(MINUTE, blocked_at, expires_at) mins
       FROM security_block_incidents WHERE ip = ? ORDER BY id`,
    [ip],
  );

test("auto-block: 30-minute block with a detailed incident, access returns on expiry, a repeat offence is blocked again", async ({ request }, info) => {
  test.setTimeout(360_000);
  const ip = lifeIp(info);
  const before = (await incidentsOf(ip)).length;
  await lowerBlockScore();

  await offendUntilBlocked(request, ip);
  await expect.poll(async () => (await incidentsOf(ip)).length, { timeout: 15_000 }).toBe(before + 1);
  const first = (await incidentsOf(ip)).at(-1)!;
  expect(first.repeat_number).toBe(before + 1);
  expect(first.mins).toBe(30);
  expect(first.network).toBe("203.0.113.0/24");
  expect(first.request_count).toBeGreaterThanOrEqual(3);
  expect(JSON.parse(first.paths_json)).toEqual(expect.arrayContaining([expect.objectContaining({ path: "/wp-login.php" })]));
  expect(JSON.parse(first.user_agents_json)).toEqual([expect.objectContaining({ ua: SCANNER_UA })]);
  const [blk] = await db<Array<{ source: string; mins: number }>>("SELECT source, TIMESTAMPDIFF(MINUTE, created_at, expires_at) mins FROM ip_blocks WHERE id = ?", [first.block_id]);
  expect(blk).toEqual({ source: "auto", mins: 30 });
  // APIs are blocked too; an auto-blocked visitor can still open the sign-in page; other addresses are fine.
  expect((await request.get("/api/projects/facets", { headers: { "X-Forwarded-For": ip } })).status()).toBe(403);
  expect((await request.get("/login", { headers: { "X-Forwarded-For": ip } })).status()).toBe(200);
  expect((await request.get("/projects", { headers: { "X-Forwarded-For": "203.0.113.122" } })).status()).toBe(200);

  // Expiry (simulated: move expires_at into the past). Access returns by itself after the block-list reload.
  await db("UPDATE ip_blocks SET expires_at = UTC_TIMESTAMP() - INTERVAL 1 SECOND WHERE id = ?", [first.block_id]);
  await pollStatus(request, "/projects", { "X-Forwarded-For": ip }, 200);

  // Repeat offence: blocked again, a new incident with the next repeat number, another 30 minutes.
  await offendUntilBlocked(request, ip);
  await expect.poll(async () => (await incidentsOf(ip)).length, { timeout: 15_000 }).toBe(before + 2);
  const second = (await incidentsOf(ip)).at(-1)!;
  expect(second.repeat_number).toBe(before + 2);
  expect(second.mins).toBe(30);
});

test("signed-in staff on an auto-blocked address are not blocked; a forged session cookie is", async ({ page, request }, info) => {
  const ip = lifeIp(info);
  expect((await request.get("/projects", { headers: { "X-Forwarded-For": ip } })).status()).toBe(403);
  const forged = await request.get("/projects", { headers: { "X-Forwarded-For": ip, Cookie: `vp_session=${"F".repeat(43)}` } });
  expect(forged.status()).toBe(403);
  await signIn(page, E2E_ROLE_EMAIL.agent, { role: "agent" });
  await page.context().setExtraHTTPHeaders({ "X-Forwarded-For": ip });
  const res = await page.goto("/projects");
  expect(res?.status()).toBe(200);
  await page.context().setExtraHTTPHeaders({});
});

test("loopback reaching the block score is logged, never blocked (auto_block_loopback = 0)", async ({ request }) => {
  await lowerBlockScore();
  for (let i = 0; i < 3; i++) await request.get("/wp-login.php", { maxRedirects: 0 });
  await expect
    .poll(
      async () =>
        Number(
          (await db<Array<{ n: number }>>(
            "SELECT COUNT(*) n FROM security_events WHERE event = 'block.auto_would_block' AND detail_json LIKE '%loopback%' AND created_at > UTC_TIMESTAMP() - INTERVAL 15 MINUTE",
          ))[0].n,
        ),
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  const [auto] = await db<Array<{ n: number }>>("SELECT COUNT(*) n FROM ip_blocks WHERE ip_or_cidr IN ('127.0.0.1', '::1') AND source = 'auto'");
  expect(Number(auto.n)).toBe(0);
  expect((await request.get("/projects")).status()).toBe(200);
});

test("Blocked visitors: one row per offender with incident history; admin unblocks now (audited, nothing deleted)", async ({ page, request }, info) => {
  const ip = lifeIp(info);
  const incidentsBefore = (await incidentsOf(ip)).length;
  await signIn(page, E2E_ADMIN_EMAIL);
  await page.goto("/admin/security");
  await expect(page.getByRole("heading", { name: "Blocked visitors" })).toBeVisible();
  const row = page.locator(`tr[data-offender="${ip}"]`);
  await expect(row).toContainText("Blocked");
  await expect(row).toContainText("Repeat offender");
  await expect(row).toContainText(/min left/);
  await page.getByText(`Incident history for ${ip}`).click();
  const history = page.locator("li[data-incident]").filter({ hasText: "/wp-login.php" });
  await expect(history.first()).toBeVisible();
  await expect(page.getByText(`Offence #${incidentsBefore}`, { exact: false }).first()).toBeVisible();

  // Grouping by network lists the address under 203.0.113.0/24.
  await page.goto("/admin/security?group=network#visitors");
  await expect(page.getByText("203.0.113.0/24", { exact: true }).first()).toBeVisible();
  await page.goto("/admin/security");

  await page.locator(`tr[data-offender="${ip}"]`).getByRole("button", { name: `Actions for ${ip}` }).click();
  const form = page.getByRole("form", { name: `Actions for ${ip}` });
  await form.getByRole("radio", { name: /Unblock now/ }).check();
  await form.getByLabel("Reason").fill("E2E: false positive");
  await form.getByRole("checkbox").check();
  page.once("dialog", (d) => d.accept());
  await form.getByRole("button", { name: "Unblock now", exact: true }).click();

  await expect
    .poll(async () => (await db<Array<{ action: string }>>("SELECT action FROM audit_log WHERE action = 'security.offender_unblock' AND entity_id = ?", [ip])).length, { timeout: 15_000 })
    .toBeGreaterThan(0);
  // Applied in-process at once; the block row is revoked, never deleted, and the incidents stay.
  await pollStatus(request, "/projects", { "X-Forwarded-For": ip }, 200, 15_000);
  const [b] = await db<Array<{ revoked_at: string | null; revoked_by: number | null }>>(
    "SELECT revoked_at, revoked_by FROM ip_blocks WHERE ip_or_cidr = ? AND source = 'auto' ORDER BY id DESC LIMIT 1",
    [ip],
  );
  expect(b.revoked_at).not.toBeNull();
  expect(b.revoked_by).not.toBeNull();
  expect((await incidentsOf(ip)).length).toBe(incidentsBefore);
});

test("/admin/security: admin blocks and unblocks with a reason; own/loopback address refused; audited", async ({ page }) => {
  await signIn(page, E2E_ADMIN_EMAIL);
  await page.goto("/admin/security");
  await expect(page.getByRole("heading", { level: 1, name: "Security" })).toBeVisible();
  await expect(page.getByText(/Auto-blocking ON/)).toBeVisible();

  const form = page.getByRole("form", { name: "Add a block or allowlist entry" });
  // Refused: the admin's own address (loopback in E2E).
  await form.getByLabel("IP address or CIDR range").fill("127.0.0.1");
  await form.getByLabel("Reason").fill("Should be refused");
  await form.getByRole("checkbox").check();
  await form.getByRole("button", { name: "Block" }).click();
  await expect(form.getByRole("status")).toContainText(/own current IP|Loopback/);

  await form.getByLabel("IP address or CIDR range").fill(UI_BLOCK_IP);
  await form.getByLabel("Reason").fill("E2E: scraping project cards");
  await form.getByRole("checkbox").check();
  await form.getByRole("button", { name: "Block" }).click();
  await expect(form.getByRole("status")).toContainText(`Blocked ${UI_BLOCK_IP}`);
  const row = page.getByRole("row").filter({ hasText: UI_BLOCK_IP }).first();
  await expect(row).toBeVisible();

  await row.getByRole("button", { name: `Unblock ${UI_BLOCK_IP}` }).click();
  const revoke = page.getByRole("form", { name: `Unblock ${UI_BLOCK_IP}` });
  await revoke.getByLabel("Reason").fill("E2E: false positive");
  page.once("dialog", (d) => d.accept()); // "Unblock 203.0.113.77?" confirmation
  await revoke.getByRole("button", { name: "Unblock", exact: true }).click();
  await expect(page.getByRole("form", { name: `Unblock ${UI_BLOCK_IP}` })).toHaveCount(0, { timeout: 15_000 });

  const audits = await db<Array<{ action: string }>>(
    "SELECT action FROM audit_log WHERE entity_type = 'ip_block' AND action IN ('security.block','security.unblock') AND created_at > UTC_TIMESTAMP() - INTERVAL 10 MINUTE",
  );
  expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["security.block", "security.unblock"]));
  const [b] = await db<Array<{ revoked_at: string | null; revoked_by: number | null }>>(
    "SELECT revoked_at, revoked_by FROM ip_blocks WHERE ip_or_cidr = ? ORDER BY id DESC LIMIT 1",
    [UI_BLOCK_IP],
  );
  expect(b.revoked_at).not.toBeNull();
  expect(b.revoked_by).not.toBeNull();
});

test("/admin/security is admin-only: an editor gets 404", async ({ page }) => {
  await signIn(page, "e2e-editor@example.test", { role: "editor" });
  const res = await page.goto("/admin/security");
  expect(res?.status()).toBe(404);
});

test("map, MapLibre worker and tiles still load under COOP/CORP", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error" && /CORP|Cross-Origin|blocked/i.test(m.text())) errors.push(m.text()); });
  await page.goto("/");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({ timeout: 30_000 });
  expect(errors).toEqual([]);
});
