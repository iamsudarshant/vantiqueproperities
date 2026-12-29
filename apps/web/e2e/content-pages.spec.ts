import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { createConnection, type ResultSetHeader, type RowDataPacket } from "../src/lib/pg-compat";
import { E2E_ADMIN_EMAIL, E2E_DATABASE_URL } from "../playwright.config";
import { signIn } from "./helpers";

/**
 * Go-live content pages (owner requests 2026-11-18): footer copyright with the current year, About / Privacy / Terms /
 * Disclaimer / FAQ / Contact / Careers / Blog render with no serious axe issues, the contact form stores an enquiry,
 * the admin content hub shows the go-live checklist, and the "Financial encumbrances" section is gone from project pages.
 * DESIGN_SHOTS=1 also writes 375 px and 1440 px screenshots to VPapp/data/design-shots (prefix c2-).
 */

const RERA = "P51800099981";
const SLUG = "e2e-content-encumbrance-p51800099981";
const SHOTS = path.resolve(__dirname, "..", "..", "..", "data", "design-shots");

// Unpublish the fixture afterwards so later specs that count published projects (phase2-admin) are not affected.
test.afterAll(async () => {
  const c = await createConnection(E2E_DATABASE_URL);
  try {
    await c.query("UPDATE projects SET is_published = 0 WHERE slug = ?", [SLUG]);
  } finally {
    await c.end();
  }
});

const PAGES: { path: string; h1: RegExp }[] = [
  { path: "/about", h1: /Property information you can check/ },
  { path: "/privacy", h1: /Privacy policy/ },
  { path: "/terms", h1: /Terms of use/ },
  { path: "/disclaimer", h1: /Disclaimer/ },
  { path: "/faq", h1: /Frequently asked questions/ },
  { path: "/contact", h1: /Contact us/ },
  { path: "/careers", h1: /Work with us/ },
  { path: "/blog", h1: /Guides and updates/ },
];

async function axe(page: Page) {
  // Let one-off animations finish (the cookie banner fades in), so contrast is measured on the settled page.
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).exclude(".maplibregl-canvas").analyze();
  return r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
}

const yearIST = () => new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", year: "numeric" }).format(new Date());

test.beforeAll(async () => {
  const c = await createConnection(E2E_DATABASE_URL);
  try {
    await c.query("DELETE FROM rera_encumbrances WHERE rera_id = ?", [RERA]);
    await c.query("DELETE FROM rera_project_details WHERE rera_id = ?", [RERA]);
    await c.query("DELETE FROM rera_registrations WHERE rera_id = ?", [RERA]);
    await c.query("DELETE FROM projects WHERE slug = ?", [SLUG]);
    const [proj] = await c.query<ResultSetHeader>(
      "INSERT INTO projects (slug, name, pincode, is_published, derived_status, latest_completion, total_units) VALUES (?, 'E2E Content Tower', '400064', 1, 'ongoing', '2027-12-31', 20)",
      [SLUG],
    );
    await c.query(
      `INSERT INTO rera_registrations (rera_id, project_id, registered_name, promoter_name_raw, status, source_id, snapshot_as_of, registration_date, original_completion, proposed_completion, total_units)
       VALUES (?, ?, 'E2E CONTENT TOWER', 'E2E CONTENT PROMOTERS', 'ongoing', (SELECT id FROM sources WHERE code = 'askrera_maharera_projects'), '2026-11-14', '2022-01-10', '2027-12-31', '2027-12-31', 20)`,
      [RERA, proj.insertId],
    );
    // Encumbrance data exists in the database; it must not be rendered as a section on the public page.
    await c.query("INSERT INTO rera_project_details (rera_id, has_financial_encumbrance, bank_name, pincode) VALUES (?, 1, 'E2E Bank', '400064')", [RERA]);
    await c.query("INSERT INTO rera_encumbrances (rera_id, lender, asset_details) VALUES (?, 'E2E Lender Ltd', 'Project land')", [RERA]);
  } finally {
    await c.end();
  }
});

test("footer shows the current year, owner credit, link columns and the disclaimer", async ({ page }) => {
  await page.goto("/about");
  const footer = page.locator("[data-site-footer]");
  await expect(footer.locator("[data-copyright]")).toHaveText(`© ${yearIST()} Vantique Properties. Designed and developed by Studioforks Solutions`);
  await expect(footer.locator("[data-disclaimer]")).toContainText("not legal, financial or investment advice");
  for (const name of ["About us", "Privacy policy", "Terms of use", "Disclaimer", "FAQ", "Contact us", "Careers", "Blog"]) {
    await expect(footer.getByRole("link", { name, exact: true })).toBeVisible();
  }
});

for (const p of PAGES) {
  test(`${p.path} renders with metadata and no serious axe issues`, async ({ page }) => {
    const res = await page.goto(p.path);
    expect(res?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(p.h1);
    await expect(page).toHaveTitle(/Vantique Properties/);
    expect(await page.locator('meta[name="description"]').getAttribute("content")).toBeTruthy();
    expect(await page.locator('meta[property="og:title"]').getAttribute("content")).toBeTruthy();
    // No placeholder text for missing company details.
    await expect(page.locator("main")).not.toContainText(/\bTBD\b|lorem ipsum|placeholder/i);
    expect(await axe(page)).toEqual([]);
  });
}

test("FAQ: accordion opens and FAQPage JSON-LD is present", async ({ page }) => {
  await page.goto("/faq");
  const item = page.locator("details#coverage");
  await expect(item).not.toHaveAttribute("open", "");
  await item.locator("summary").click();
  await expect(item).toHaveAttribute("open", "");
  await expect(item).toContainText("never as 0");
  // The root layout also emits Organization/WebSite JSON-LD, so look for the FAQPage block among all of them.
  const blocks = await page.locator('script[type="application/ld+json"]').allTextContents();
  const types = blocks.flatMap((b) => [JSON.parse(b)].flat().map((o: { "@type"?: string }) => o["@type"]));
  expect(types).toContain("FAQPage");
});

test("blog shows no drafts publicly; careers says when there are no open roles", async ({ page }) => {
  await page.goto("/blog");
  await expect(page.locator("[data-no-posts]")).toBeVisible();
  expect((await page.goto("/blog/how-to-check-a-maharera-registration"))?.status()).toBe(404);
  await page.goto("/careers");
  await expect(page.getByRole("heading", { name: "No open roles right now" })).toBeVisible();
});

test("contact form validates, then stores the message as an enquiry", async ({ page }, info) => {
  const email = `contact-${info.project.name}-${Date.now()}@example.test`;
  await page.goto("/contact");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.locator("form").getByRole("alert")).toContainText("Please check the highlighted fields");
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("E2E Visitor");
  await page.getByRole("textbox", { name: "Email", exact: true }).fill(email);
  await page.getByRole("combobox", { name: "Subject", exact: true }).selectOption("Report a data correction");
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("The completion date for P51800099981 looks wrong.");
  await page.getByLabel(/I agree that Vantique Properties may use these details/).check();
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.locator("[data-contact-success]")).toContainText("your message has been received");
  const c = await createConnection(E2E_DATABASE_URL);
  try {
    const [rows] = await c.query<RowDataPacket[]>(
      "SELECT name, subject, message, page_url, consent, stage, lead_source, buyer_id FROM enquiries WHERE email = ?", [email],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: "E2E Visitor", subject: "Report a data correction", page_url: "/contact", consent: 1 });
    // The contact form feeds the CRM: a new lead from the contact form, linked to a buyer.
    expect(rows[0]).toMatchObject({ stage: "new_lead", lead_source: "contact_form" });
    expect(rows[0].buyer_id).not.toBeNull();
  } finally {
    await c.end();
  }
});

test("project page no longer renders the Financial encumbrances section", async ({ page }) => {
  await page.goto(`/projects/${SLUG}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("E2E Content Tower");
  await expect(page.locator("#m-encumbrances")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /Financial encumbrances/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /^Encumbrances/ })).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText("E2E Lender Ltd");
});

test("admin content hub shows the go-live checklist and lawyer note; settings save is audited", async ({ page }, info) => {
  test.skip(info.project.name === "mobile", "admin flows run on desktop");
  await signIn(page, E2E_ADMIN_EMAIL);
  await page.goto("/admin/content");
  await expect(page.locator("[data-lawyer-note]")).toContainText("reviewed by your lawyer");
  await expect(page.locator('[data-check="grievance_officer_email"]')).toContainText("Needed before go-live");
  expect(await axe(page)).toEqual([]);

  await page.goto("/admin/content/settings");
  await page.getByLabel("Grievance officer email").fill("not-an-email");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.locator("form").getByRole("alert")).toContainText("Please fix the highlighted settings");
  await page.getByLabel("Grievance officer email").fill("grievance@example.test");
  await page.getByLabel("Careers email").fill("careers@example.test");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.locator("form").getByRole("status")).toContainText("Saved 2 changes");
  expect(await axe(page)).toEqual([]);

  await page.goto("/careers");
  await expect(page.getByRole("link", { name: "careers@example.test" })).toBeVisible();
  await page.goto("/privacy");
  await expect(page.locator("[data-grievance]")).toContainText("grievance@example.test");

  // Restore: clear the values so other runs start from an empty settings table.
  await page.goto("/admin/content/settings");
  await page.getByLabel("Grievance officer email").fill("");
  await page.getByLabel("Careers email").fill("");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.locator("form").getByRole("status")).toContainText("Saved 2 changes");
});

test("design screenshots (DESIGN_SHOTS=1)", async ({ page }, info) => {
  test.skip(!process.env.DESIGN_SHOTS || info.project.name !== "desktop", "only when DESIGN_SHOTS=1");
  mkdirSync(SHOTS, { recursive: true });
  for (const width of [375, 1440]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
    for (const p of [...PAGES.map((x) => x.path), `/projects/${SLUG}`]) {
      await page.goto(p);
      const name = p === "/" ? "home" : p.replace(/^\//, "").replace(/\//g, "-").replace(/-p518\d+$/, "");
      await page.screenshot({ path: path.join(SHOTS, `c2-${name}-${width}.png`), fullPage: true });
    }
  }
});
