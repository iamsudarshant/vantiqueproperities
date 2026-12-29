import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { createConnection, type Connection, type ResultSetHeader, type RowDataPacket } from "../src/lib/pg-compat";
import { E2E_ADMIN_EMAIL, E2E_DATABASE_URL } from "../playwright.config";
import { signIn } from "./helpers";

/**
 * Admin → Projects → [id] full record editor (owner request 2026-11-18: "all the data which are present in project details
 * page and permission to edit anything"). Seeds one registration with a captured MahaRERA page in the disposable E2E
 * database, runs the real dd:merge against it, edits through the UI, and checks that a second dd:merge keeps the edits.
 */

const RERA = "P51800099971";
const SLUG = "e2e-record-editor-p51800099971";
const DEV_SLUG = "e2e-record-editor-promoters";
const CAPTURED_BUILDING = "E2E CAPTURED BLOCK";
const CTS_FROM_CAPTURE = "901,902";
const CTS_ADMIN = "901, 902 and 903 (E2E corrected)";

const PAYLOAD = {
  file: "e2e-record-editor.png", viewId: "99971", image: { kind: "screenshot", width: 1463, height: 1500, tilesRead: 2 },
  basic: { _tile: 0, registrationNumber: RERA, registrationDate: "10/01/2022", projectStatus: "New Project", projectName: "E2E Record Editor",
    originalCompletion: "31/12/2027", revisedCompletion: "31/12/2027", planningAuthority: "MCGM", planningAuthorityFullName: "" },
  land: { _tile: 0, ctsSurveyNo: CTS_FROM_CAPTURE, projectLandAreaSqm: "1200.5", approvedLayoutAreaSqm: "1200.5" },
  address: { _tile: 1, address: "Plot 9", street: "Link Road", locality: "Malad West", state: "MAHARASHTRA", district: "Mumbai Suburban", taluka: "Borivali", village: "Malad", pincode: "400064" },
  promoter: { _tile: 1, type: "Company", name: "E2E RECORD EDITOR PROMOTERS PRIVATE LIMITED" },
  directors: { _tile: 1, rows: [] },
  landowners: { _tile: 1, typesChecked: ["Promoter"], rows: [] },
  litigation: { _tile: 2, answer: "No", rows: [] },
  buildings: { _tile: 3, rows: [{ name: CAPTURED_BUILDING, wing: "NA", sanctionedFloors: "14" }], total: "1" },
  units: { _tile: 3, rows: [{ building: CAPTURED_BUILDING, apartmentType: "2BHK", carpetAreaSqm: "60.5", count: "40" }] },
  parking: { _tile: 3, buildings: [] },
  financialEncumbrance: { _tile: 4, answer: "No", rows: [] },
  complaints: { _tile: 5, rows: [] },
  appeals: { _tile: 5, rows: [] },
  unreadable: [], otherObservations: [],
};

test.describe.configure({ mode: "serial" });

let projectId = 0;

async function withDb<T>(fn: (c: Connection) => Promise<T>): Promise<T> {
  const c = await createConnection(E2E_DATABASE_URL);
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

async function one<T = RowDataPacket>(sql: string, params: unknown[] = []): Promise<T | undefined> {
  return withDb(async (c) => ((await c.query<RowDataPacket[]>(sql, params))[0][0] as T | undefined));
}

/** The real `npm run dd:merge -- --rera=… --apply`, pointed at the disposable E2E database only. */
function ddMerge() {
  const db = new URL(E2E_DATABASE_URL).pathname.slice(1);
  if (!/_test$/.test(db)) throw new Error("Refusing to merge outside an E2E *_test database");
  const root = path.resolve(__dirname, "..");
  return execFileSync(process.execPath, [path.join(root, "node_modules", "tsx", "dist", "cli.mjs"), "--conditions=react-server", "scripts/dd-merge.ts", `--rera=${RERA}`, "--apply"], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: E2E_DATABASE_URL, AUTH_SECRET: process.env.AUTH_SECRET ?? "e2e-record-editor-secret-0123456789abcdef" },
    encoding: "utf8",
    timeout: 120_000,
  });
}

async function cleanup(c: Connection) {
  const like = `${RERA}:%`;
  await c.query("DELETE FROM field_provenance WHERE entity_id = ? OR entity_id LIKE ? OR (entity_type = 'litigation' AND entity_id IN (SELECT CAST(id AS CHAR) FROM litigation WHERE rera_id = ?))", [RERA, like, RERA]);
  await c.query("DELETE FROM field_provenance WHERE entity_type IN ('developers','project') AND entity_id IN (SELECT CAST(id AS CHAR) FROM developers WHERE slug = ? UNION SELECT CAST(id AS CHAR) FROM projects WHERE slug = ?)", [DEV_SLUG, SLUG]);
  await c.query("DELETE FROM conflict_log WHERE entity_id = ? OR entity_id LIKE ?", [RERA, like]);
  for (const t of ["research_findings", "risk_assessments", "litigation", "rera_buildings", "rera_unit_types", "rera_parking", "rera_promoter_persons", "rera_professionals", "rera_agents", "qpr", "rera_encumbrances", "rera_documents"]) {
    await c.query(`DELETE FROM ${t} WHERE rera_id = ?`, [RERA]);
  }
  await c.query("DELETE FROM extracted_fields ef USING source_files f WHERE f.id = ef.file_id AND f.related_rera_id = ?", [RERA]);
  await c.query("DELETE FROM file_extractions e USING source_files f WHERE f.id = e.file_id AND f.related_rera_id = ?", [RERA]);
  await c.query("DELETE FROM source_files WHERE related_rera_id = ?", [RERA]);
  await c.query("DELETE FROM rera_project_details WHERE rera_id = ?", [RERA]);
  await c.query("DELETE FROM rera_registrations WHERE rera_id = ?", [RERA]);
  await c.query("DELETE FROM location_candidates WHERE project_id IN (SELECT id FROM projects WHERE slug = ?)", [SLUG]);
  await c.query("DELETE FROM projects WHERE slug = ?", [SLUG]);
  await c.query("DELETE FROM developers WHERE slug = ?", [DEV_SLUG]);
}

test.beforeAll(async () => {
  await withDb(async (c) => {
    await cleanup(c);
    const [dev] = await c.query<ResultSetHeader>(
      "INSERT INTO developers (legal_name, normalized_name, slug) VALUES ('E2E RECORD EDITOR PROMOTERS PRIVATE LIMITED', 'E2E RECORD EDITOR PROMOTERS', ?)", [DEV_SLUG],
    );
    const [proj] = await c.query<ResultSetHeader>(
      "INSERT INTO projects (slug, seed_rera_id, name, developer_id, pincode, is_published, derived_status, latest_completion, total_units) VALUES (?, ?, 'E2E Record Editor', ?, '400064', 1, 'ongoing', '2027-12-31', 40)",
      [SLUG, RERA, dev.insertId],
    );
    projectId = proj.insertId;
    await c.query(
      `INSERT INTO rera_registrations (rera_id, project_id, developer_id, registered_name, promoter_name_raw, status, source_id, snapshot_as_of, registration_date, original_completion, proposed_completion, total_units, grouping_method)
       VALUES (?, ?, ?, 'E2E RECORD EDITOR', 'E2E RECORD EDITOR PROMOTERS PRIVATE LIMITED', 'ongoing', (SELECT id FROM sources WHERE code = 'askrera_maharera_projects'), '2026-11-14', '2022-01-10', '2027-12-31', '2027-12-31', 40, 'single')`,
      [RERA, projectId, dev.insertId],
    );
    const [f] = await c.query<ResultSetHeader>(
      "INSERT INTO source_files (rel_path, ext, kind, bytes, sha256, status, related_rera_id, processed_at) VALUES ('e2e-record-editor.png', '.png', 'image', 1, REPEAT('7', 64), 'processed', ?, UTC_TIMESTAMP())", [RERA],
    );
    await c.query(
      "INSERT INTO file_extractions (file_id, engine, engine_version, status, payload, payload_sha, registration_no) VALUES (?, 'claude-session', 'e2e', 'ok', ?, REPEAT('b', 64), ?)",
      [f.insertId, JSON.stringify(PAYLOAD), RERA],
    );
  });
  // The captured page reaches the project through the real merge (as in production).
  ddMerge();
});

test.afterAll(async () => {
  await withDb(cleanup);
});

async function axe(page: Page) {
  // Let one-off animations finish (the cookie banner fades in), so contrast is measured on the settled page.
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).exclude(".maplibregl-canvas").analyze();
  return r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
}

const SOURCE = "MahaRERA page re-checked on 18/11/2026 (E2E)";

async function fillSource(scope: Locator, text = SOURCE) {
  await scope.getByLabel(/^(Source \/ evidence|Reason \/ evidence)$/).fill(text);
}

test("captured values are on the project before any edit", async ({ page }) => {
  await signIn(page, E2E_ADMIN_EMAIL); // the dossier modules are team-only by default (plan F1)
  expect((await one<{ cts_survey_no: string }>("SELECT cts_survey_no FROM rera_project_details WHERE rera_id = ?", [RERA]))?.cts_survey_no).toBe(CTS_FROM_CAPTURE);
  await page.goto(`/projects/${SLUG}`);
  await expect(page.locator("#m-land")).toContainText(CTS_FROM_CAPTURE);
  await expect(page.locator("#m-building")).toContainText(CAPTURED_BUILDING);
});

test("edit a scalar field: validated, audited, shown on the public page", async ({ page }) => {
  await signIn(page, E2E_ADMIN_EMAIL);
  await page.goto(`/admin/projects/${projectId}#land`);
  const form = page.locator('[data-edit-group="land"]');
  await expect(form.getByLabel("CTS / survey number")).toHaveValue(CTS_FROM_CAPTURE);

  // Validation: a bad number and a missing source are reported next to the fields; nothing is saved.
  await form.getByLabel("Project land area").fill("twelve hundred");
  await form.getByRole("button", { name: /^Save/ }).click();
  await expect(form.getByText("Number only (use . for decimals).")).toBeVisible();
  await expect(form.getByLabel("Project land area")).toHaveAttribute("aria-invalid", "true");
  await expect(form.getByText(/Add a source \/ evidence note/)).toBeVisible();
  expect((await one<{ cts_survey_no: string }>("SELECT cts_survey_no FROM rera_project_details WHERE rera_id = ?", [RERA]))?.cts_survey_no).toBe(CTS_FROM_CAPTURE);

  await form.getByLabel("Project land area").fill("1200.5");
  await form.getByLabel("CTS / survey number").fill(CTS_ADMIN);
  await fillSource(form);
  await form.getByRole("button", { name: /^Save/ }).click();
  await expect(form.getByText(/Saved 1 change\./)).toBeVisible({ timeout: 30_000 });

  const a = await one<{ actor_id: number; diff_json: string }>("SELECT actor_id, diff_json FROM audit_log WHERE action = 'project_edit.land' AND entity_id = ? ORDER BY id DESC LIMIT 1", [RERA]);
  expect(a?.actor_id).toBeTruthy();
  expect(JSON.parse(a!.diff_json)).toMatchObject({ changes: [{ col: "cts_survey_no", before: CTS_FROM_CAPTURE, after: CTS_ADMIN }], sourceNote: SOURCE });
  expect(await one("SELECT source_type FROM field_provenance WHERE entity_type = 'rera_project_details' AND entity_id = ? AND field_name = 'cts_survey_no' AND is_current = 1", [RERA])).toMatchObject({ source_type: "admin_edit" });
  expect(await one("SELECT old_value, new_value FROM record_history WHERE entity = 'rera_project_details' AND entity_id = ? AND field = 'cts_survey_no' ORDER BY id DESC LIMIT 1", [RERA])).toMatchObject({ old_value: CTS_FROM_CAPTURE, new_value: CTS_ADMIN });

  await page.goto(`/projects/${SLUG}`);
  await expect(page.locator("#m-land")).toContainText(CTS_ADMIN);
});

test("add, edit and remove building rows (with a confirm step); every change is audited", async ({ page }) => {
  await signIn(page, E2E_ADMIN_EMAIL);
  await page.goto(`/admin/projects/${projectId}#building`);
  const editor = page.locator('[data-row-editor="buildings"]');
  await expect(editor.locator("[data-row-id]")).toHaveCount(1);

  // Add
  await editor.locator("summary", { hasText: "Add building" }).click();
  const add = editor.locator("details[open] form").last();
  await add.getByLabel("Building name").fill("E2E Tower Z");
  await add.getByLabel("Sanctioned floors").fill("31");
  await fillSource(add);
  await add.getByRole("button", { name: "Add building" }).click();
  await expect(editor.locator("[data-row-id]")).toHaveCount(2, { timeout: 30_000 });
  const tower = editor.locator("[data-row-id]", { hasText: "E2E Tower Z" });
  await expect(tower).toContainText("31");
  await expect(tower).toContainText("Team edit");

  // Edit
  await tower.locator("summary", { hasText: "Edit" }).click();
  const edit = tower.locator("details[open] form");
  await edit.getByLabel("Sanctioned floors").fill("32");
  await fillSource(edit);
  await edit.getByRole("button", { name: "Save building" }).click();
  await expect(tower.getByText(/Saved building\./)).toBeVisible({ timeout: 30_000 });
  await expect(tower.locator("dl")).toContainText("32");

  // Remove the captured building: confirm step first, nothing deleted before it.
  const captured = editor.locator("[data-row-id]", { hasText: CAPTURED_BUILDING });
  const capturedId = Number(await captured.getAttribute("data-row-id"));
  await captured.getByRole("button", { name: new RegExp(`^Remove… building ${CAPTURED_BUILDING}`) }).click();
  const confirm = captured.locator("[data-confirm-remove]");
  await expect(confirm).toContainText(`Remove “${CAPTURED_BUILDING}”?`);
  expect(await one("SELECT id FROM rera_buildings WHERE id = ?", [capturedId])).toBeTruthy();
  await fillSource(confirm, "Not on the current MahaRERA page (E2E)");
  await confirm.getByRole("button", { name: "Confirm removal" }).click();
  await expect(editor.locator("[data-row-id]")).toHaveCount(1, { timeout: 30_000 });
  expect(await one("SELECT id FROM rera_buildings WHERE id = ?", [capturedId])).toBeUndefined();

  const actions = await withDb(async (c) => (await c.query<RowDataPacket[]>(
    "SELECT action, diff_json FROM audit_log WHERE entity_type = 'rera_buildings' AND entity_id LIKE ? ORDER BY id", [`${RERA}:%`],
  ))[0]);
  expect(actions.map((r) => r.action)).toEqual(["project_edit.add_buildings", "project_edit.update_buildings", "project_edit.remove_buildings"]);
  expect(JSON.parse(actions[2].diff_json).deleted).toMatchObject({ id: capturedId, building_name: CAPTURED_BUILDING, sanctioned_floors: 14 });

  await page.goto(`/projects/${SLUG}`);
  const mod = page.locator("#m-building");
  await expect(mod).toContainText("E2E Tower Z");
  await expect(mod.locator("tr", { hasText: "E2E Tower Z" })).toContainText("32");
  await expect(mod).not.toContainText(CAPTURED_BUILDING);
});

test("a later dd:merge keeps the admin values and does not re-add the removed row", async ({ page }) => {
  const out = ddMerge();
  expect(out).toContain("admin edit kept");
  expect((await one<{ cts_survey_no: string }>("SELECT cts_survey_no FROM rera_project_details WHERE rera_id = ?", [RERA]))?.cts_survey_no).toBe(CTS_ADMIN);
  const names = await withDb(async (c) => (await c.query<RowDataPacket[]>("SELECT building_name, sanctioned_floors FROM rera_buildings WHERE rera_id = ?", [RERA]))[0]);
  expect(names.map((r) => [r.building_name, r.sanctioned_floors])).toEqual([["E2E Tower Z", 32]]);

  await signIn(page, E2E_ADMIN_EMAIL);
  await page.goto(`/projects/${SLUG}`);
  await expect(page.locator("#m-land")).toContainText(CTS_ADMIN);
  await expect(page.locator("#m-building")).not.toContainText(CAPTURED_BUILDING);
});

test("editor page: every section collapsible, no serious or critical axe violations", async ({ page }) => {
  await signIn(page, E2E_ADMIN_EMAIL);
  await page.goto(`/admin/projects/${projectId}`);
  for (const title of ["Registry record", "Land & ownership", "Promoter & directors", "Buildings & construction", "Apartments & units", "Parking", "Legal & financial"]) {
    await expect(page.getByRole("button", { name: `Collapse section: ${title}` })).toBeVisible();
  }
  // An open edit form and the validation state are part of the check.
  const units = page.locator('[data-row-editor="unitTypes"]');
  await units.locator("summary", { hasText: "Edit" }).first().click();
  const form = units.locator("details[open] form").first();
  await form.getByLabel("Booked units").fill("41");
  await form.getByRole("button", { name: "Save unit type" }).click();
  await expect(form.getByText("Booked units cannot exceed the number of units.")).toBeVisible();
  // Back to the top: otherwise whatever sits under the sticky site header at this scroll position is reported as
  // "target-size" (overlap), which depends on the scroll offset, not on the control.
  await page.evaluate(() => window.scrollTo(0, 0));
  expect(await axe(page)).toEqual([]);
});
