import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { createConnection, type ResultSetHeader, type RowDataPacket } from "../src/lib/pg-compat";
import { E2E_ADMIN_EMAIL, E2E_DATABASE_URL, E2E_DD_PROJECTS_DIR } from "../playwright.config";
import { signIn } from "./helpers";

/**
 * Due-diligence dossier (/projects/[slug]), Admin → Source files and the Manual checks panel.
 * Seeds one registration in the E2E database with a pending complaint and one source file that points at a real
 * owner screenshot in VPapp/projects (the files route streams it). Never touches the live database.
 */

const RERA = "P51800099991";
const SLUG = "e2e-dd-tower-p51800099991";
const PENDING_CASE = "CC00600E2E0001";
// 20 spec modules minus "Source files", "Approvals" and "Technical documents" (owner decision 2026-11-18).
const DOSSIER_MODULE_COUNT = 16; // "Financial encumbrances" removed from the public page (owner request 2026-11-18)
const FORBIDDEN = /public_project_view|screenshot|\btile \d|Ask AI/i;
// The e2e server reads source files from this fixture folder (DD_PROJECTS_DIR in playwright.config.ts).
const PROJECTS_DIR = E2E_DD_PROJECTS_DIR;

test.describe.configure({ mode: "serial" });

let fileId = 0;

async function axe(page: Page) {
  // Let one-off animations finish (the cookie banner fades in), so contrast is measured on the settled page.
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).exclude(".maplibregl-canvas").analyze();
  return r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
}

test.beforeAll(async () => {
  const image = readdirSync(PROJECTS_DIR).find((f) => f.toLowerCase().endsWith(".png"));
  if (!image) throw new Error(`No PNG in ${PROJECTS_DIR} for the source-file viewer test.`);
  const c = await createConnection(E2E_DATABASE_URL);
  try {
    // Idempotent: clear a previous run's rows.
    await c.query("DELETE FROM research_findings WHERE rera_id = ?", [RERA]);
    await c.query("DELETE FROM risk_assessments WHERE rera_id = ?", [RERA]);
    await c.query("DELETE FROM litigation WHERE rera_id = ?", [RERA]);
    await c.query("DELETE FROM extracted_fields ef USING source_files f WHERE f.id = ef.file_id AND f.related_rera_id = ?", [RERA]);
    await c.query("DELETE FROM file_extractions e USING source_files f WHERE f.id = e.file_id AND f.related_rera_id = ?", [RERA]);
    await c.query("DELETE FROM source_files WHERE related_rera_id = ? OR rel_path = ?", [RERA, image]);
    await c.query("DELETE FROM rera_project_details WHERE rera_id = ?", [RERA]);
    await c.query("DELETE FROM rera_registrations WHERE rera_id = ?", [RERA]);
    await c.query("DELETE FROM projects WHERE slug = ?", [SLUG]);
    await c.query("DELETE FROM developers WHERE slug = 'e2e-dd-promoters'");

    const [dev] = await c.query<ResultSetHeader>(
      "INSERT INTO developers (legal_name, normalized_name, slug, cin_or_llpin) VALUES ('E2E DD PROMOTERS PRIVATE LIMITED', 'E2E DD PROMOTERS', 'e2e-dd-promoters', 'U45200MH2001PTC123456')",
    );
    const [proj] = await c.query<ResultSetHeader>(
      "INSERT INTO projects (slug, name, developer_id, pincode, is_published, derived_status, latest_completion, total_units) VALUES (?, 'E2E DD Tower', ?, '400064', 1, 'ongoing', '2027-12-31', 40)",
      [SLUG, dev.insertId],
    );
    await c.query(
      `INSERT INTO rera_registrations (rera_id, project_id, developer_id, registered_name, promoter_name_raw, status, source_id, snapshot_as_of, registration_date, original_completion, proposed_completion, total_units)
       VALUES (?, ?, ?, 'E2E DD TOWER', 'E2E DD PROMOTERS PRIVATE LIMITED', 'ongoing', (SELECT id FROM sources WHERE code = 'askrera_maharera_projects'), '2026-11-14', '2022-01-10', '2027-12-31', '2027-12-31', 40)`,
      [RERA, proj.insertId, dev.insertId],
    );
    await c.query(
      `INSERT INTO rera_project_details (rera_id, cts_survey_no, land_area_sqm, litigation_declared, has_financial_encumbrance, project_status_text, address_line, village, pincode)
       VALUES (?, '1447, 1459', 1601.3, 0, 0, 'New Project', 'Plot 12, Link Road', 'Malad', '400064')`, [RERA],
    );
    await c.query(
      `INSERT INTO litigation (rera_id, forum, case_no, parties, status, match_method, match_confidence, review_status, entry_kind, summary)
       VALUES (?, 'maharera_complaint', ?, 'A Buyer vs E2E DD Promoters', 'Hearing scheduled', 'rera_no', 1, 'pending', 'project_file', 'Complaint against the promoter (delay)')`, [RERA, PENDING_CASE],
    );
    const bytes = statSync(path.join(PROJECTS_DIR, image)).size;
    const [f] = await c.query<ResultSetHeader>(
      `INSERT INTO source_files (rel_path, ext, kind, bytes, sha256, status, related_rera_id, processed_at)
       VALUES (?, '.png', 'image', ?, REPEAT('e', 64), 'manual_review', ?, UTC_TIMESTAMP())`, [image, bytes, RERA],
    );
    fileId = f.insertId;
    const [x] = await c.query<ResultSetHeader>(
      "INSERT INTO file_extractions (file_id, engine, engine_version, status, payload, payload_sha, registration_no) VALUES (?, 'claude-session', 'e2e', 'ok', NULL, REPEAT('a', 64), ?)",
      [fileId, RERA],
    );
    for (const [p, sec, orig, norm, unit, tile, st] of [
      ["image.height", "image", "2940", "2940", null, null, "unverified"],
      ["basic.registrationNumber", "basic", RERA, RERA, null, "0", "verified"],
      ["land.projectLandAreaSqm", "land", "1601.3", "1601.3", "sqm", "0", "unverified"],
      ["address.village", "address", "Malad", "Malad", null, "1", "manual_review"],
      ["complaints.rows.0.complaintNo", "complaints", PENDING_CASE, PENDING_CASE, null, "2", "unverified"],
    ] as const) {
      await c.query(
        "INSERT INTO extracted_fields (extraction_id, file_id, field_path, section, original_value, normalized_value, unit, tile_or_page, confidence, verification_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0.85, ?)",
        [x.insertId, fileId, p, sec, orig, norm, unit, tile, st],
      );
    }
  } finally {
    await c.end();
  }
});

// Other specs count published projects (e.g. "6 location pending"): take the seeded project off the public site again.
test.afterAll(async () => {
  const c = await createConnection(E2E_DATABASE_URL);
  try {
    await c.query("UPDATE projects SET is_published = 0 WHERE slug = ?", [SLUG]);
  } finally {
    await c.end();
  }
});

test("manual checks: recording a court search recomputes the risk and changes the verdict reasons", async ({ page }) => {
  await signIn(page, E2E_ADMIN_EMAIL);
  await page.goto(`/admin/rera/${RERA}/checks`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Manual checks");

  // First assessment (none exists yet for the seeded registration).
  await page.getByRole("button", { name: "Recompute risk" }).click();
  await expect(page.locator("[data-current-verdict]")).toBeVisible({ timeout: 30_000 });
  const before = (await page.locator("[data-verdict-reasons]").first().innerText()).trim();
  expect(before).not.toBe("");

  const form = page.getByRole("form", { name: "Court-record search" });
  await form.getByLabel("Source URL").fill("https://services.ecourts.gov.in/ecourtindia_v6/");
  await form.getByLabel("Source name").fill("eCourts case status (party name search)");
  await form.getByRole("button", { name: "Record court search" }).click();
  await expect(form.locator("[data-new-verdict]")).toBeVisible({ timeout: 30_000 });
  await expect(form.getByRole("status").first()).toContainText("Court-record search recorded");

  await page.reload();
  const after = (await page.locator("[data-verdict-reasons]").first().innerText()).trim();
  expect(after).not.toBe(before);
  await expect(page.getByRole("list", { name: "Checks required before BUY" })).toContainText("Court-record search recorded");
  await expect(page.getByText("Court-record search: no cases found (eCourts, Bombay High Court, NCLT)")).toBeVisible();

  // Audited.
  const c = await createConnection(E2E_DATABASE_URL);
  const [[a]] = await c.query<RowDataPacket[]>("SELECT COUNT(*) n FROM audit_log WHERE action = 'dd.court_search'");
  await c.end();
  expect(Number(a.n)).toBeGreaterThanOrEqual(1);
});

test("team dossier shows the verdict module with reasons and the pending complaint", async ({ page }) => {
  await signIn(page, E2E_ADMIN_EMAIL);
  await page.goto(`/projects/${SLUG}`);
  await expect(page.locator("[data-module]")).toHaveCount(DOSSIER_MODULE_COUNT);
  const final = page.locator("#m-final");
  await expect(final.locator("[data-verdict]")).toBeVisible();
  await expect(final.locator("[data-verdict-reasons] li").first()).toBeVisible();
  await expect(page.locator("#m-complaints")).toContainText(PENDING_CASE);
  await expect(page.locator("#m-legal")).toContainText("Court-record search: no cases found");
  await expect(page.locator("#m-final [data-disclaimer]")).toBeVisible();
  for (const gone of ["#m-files", "#m-approvals", "#m-documents"]) await expect(page.locator(gone)).toHaveCount(0);
  await expect(page.locator("[data-locked]")).toHaveCount(0);
  // Modules without data say so instead of disappearing; areas in sq m and sq ft at 2 dp.
  await expect(page.locator("#m-parking [data-state=missing]")).toContainText("Not available in source files");
  await expect(page.locator("#m-land")).toContainText("1,601.30 sq m");
  await expect(page.locator("#m-land")).toContainText("17,236.25 sq ft");
  // Risk module: 8 categories with a text band label each; risk and buyer modules carry the disclaimer.
  await expect(page.locator("#m-risk [data-risk-category]")).toHaveCount(8);
  await expect(page.locator("#m-risk [data-risk-category]").first()).toContainText(/(Low|Moderate|High|Very high|Critical) risk/);
  await expect(page.locator("#m-risk [data-disclaimer]")).toBeVisible();
  await expect(page.locator("#m-buyer [data-disclaimer]")).toBeVisible();
  // Staff get no enquiry form (owner decision 2).
  await expect(page.locator("#enquire")).toHaveCount(0);
  expect(await page.content()).not.toMatch(FORBIDDEN);
  expect(await axe(page)).toEqual([]);
});

test("anonymous dossier: overview public, every other module locked with no data (plan F1)", async ({ page }) => {
  await page.goto(`/projects/${SLUG}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("E2E DD Tower");
  // Only the overview module renders; the other 15 are locked placeholders (title + sign-in link, no data).
  await expect(page.locator("[data-module]")).toHaveCount(1);
  await expect(page.locator("#m-overview [data-module]")).toBeVisible();
  await expect(page.locator("[data-locked]")).toHaveCount(DOSSIER_MODULE_COUNT - 1);
  await expect(page.getByRole("navigation", { name: "Dossier sections" })).toBeVisible();
  await expect(page.locator('[data-locked="m-final-locked"]')).toContainText("available to the Vantique team");
  await expect(page.locator('[data-locked="m-land-locked"]').getByRole("link", { name: "Sign in" })).toHaveAttribute("href", `/login?next=${encodeURIComponent(`/projects/${SLUG}`)}`);
  const html = await page.content();
  for (const gone of ["1,601.30 sq m", "1447, 1459", "Plot 12, Link Road", "Overall risk band", "Data coverage", "U45200MH2001PTC123456", "/api/admin/dd/files"]) expect(html).not.toContain(gone);
  expect(html).not.toMatch(/\bBUY\b|\bHOLD\b/);
  // Pending complaints never render publicly.
  expect(html).not.toContain(PENDING_CASE);
  await expect(page.locator("[data-verdict]")).toHaveCount(0);
  // Public facts stay: MahaRERA registration card and the enquiry form.
  await expect(page.locator("#regs-section")).toContainText(RERA);
  await expect(page.locator("#enquire")).toBeVisible();
  // Disclaimer: site footer. No evidence file names, tiles or Ask AI.
  await expect(page.locator("footer [data-disclaimer]")).toContainText("not legal, financial or investment advice");
  expect(html).not.toMatch(FORBIDDEN);
  expect(await axe(page)).toEqual([]);
});

test("admin source files: list, detail with evidence image and field review, no file names", async ({ page }) => {
  await signIn(page, E2E_ADMIN_EMAIL);
  await page.goto("/admin/source-files");
  await expect(page.getByRole("heading", { level: 1, name: "Source files" })).toBeVisible();
  await expect(page.locator('[data-stat="Total files"] p.text-2xl')).not.toHaveText("0");
  await expect(page.getByRole("link", { name: "Source files" })).toHaveAttribute("aria-current", "page");
  expect(await axe(page)).toEqual([]);

  expect(await page.content()).not.toMatch(FORBIDDEN);
  await page.goto(`/admin/source-files?q=${RERA}`);
  const row = page.locator(`tr[data-file-id="${fileId}"]`);
  await expect(row).toBeVisible();
  await row.getByRole("link").first().click();
  await expect(page).toHaveURL(new RegExp(`/admin/source-files/${fileId}$`));

  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`MahaRERA assessment record #${fileId} · ${RERA} E2E DD Tower`);
  const img = page.getByRole("img", { name: /^Evidence for MahaRERA assessment record/ });
  await expect(img).toBeVisible();
  await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  expect(await page.content()).not.toMatch(FORBIDDEN);

  // Discrepancies list → verify the manual-review field.
  const disc = page.locator("#discrepancies");
  await expect(disc).toContainText("address.village");
  await disc.getByRole("button", { name: "Verify" }).first().click();
  await expect(disc).toContainText("No field needs review in this file.", { timeout: 15_000 });
  expect(await axe(page)).toEqual([]);
});
