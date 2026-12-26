import { expect, test } from "@playwright/test";
import { createConnection, type RowDataPacket } from "../src/lib/pg-compat";
import path from "node:path";
import os from "node:os";
import { E2E_ADMIN_EMAIL, E2E_DATABASE_URL } from "../playwright.config";
import { signIn } from "./helpers";

// Brand linking on Admin → Promoters → Brands, against the disposable E2E database.
const SHOTS = process.env.E2E_SHOTS_DIR ?? path.join(os.tmpdir(), "vpapp-e2e-shots");

const DEVS: Array<[number, string, string[]]> = [
  [900001, "MARATHON REALTY PVT LTD", ["MARATHON FUTUREX 2", "MARATHON FUTUREX 3"]],
  [900002, "MARATHON NEXTGEN REALTY LTD", ["MARATHON NEOSQUARE A", "MARATHON NEOPARK B"]],
  [900003, "MARATHON NEXTEGEN REALTY LTD", ["MARATHON FUTUREX 1"]],
  [900004, "SANVO RESORTS PVT. LTD.", ["MARATHON NEXZONE A", "MARATHON NEXZONE B", "MARATHON NEXZONE C"]],
  [900005, "Piramal Sunteck Realty Pvt. Ltd.", ["Signia Waterfront"]],
  [900006, "PRL Developers Private Limited", ["Piramal Revanta - Tower 1", "Piramal Revanta - Tower 2"]],
  [900007, "Glider Buildcon Realtors Private Limited", ["Piramal Aranya - Wing A", "Piramal Aranya - Wing B"]],
  [900008, "SHREE SAI DEVELOPERS", ["Sai Darshan"]],
  [900009, "SHREE SAI BUILDERS PVT LTD", ["Sai Kripa"]],
];

const DEV_IDS = DEVS.map(([id]) => id);
const RERA_PREFIX = "P5190099";

/**
 * Removes everything this spec seeds or causes (registrations, promoters, the brand groups created by confirming
 * suggestions, their links/history/audit rows), so other specs (e.g. phase2's dashboard counts) and the next project's
 * run of this spec see the shared E2E database as if this spec never ran.
 */
async function cleanup() {
  const db = await createConnection(E2E_DATABASE_URL);
  try {
    const [groups] = await db.query<RowDataPacket[]>(
      `SELECT group_id FROM brand_links WHERE developer_id IN (?)
       UNION SELECT prev_group_id FROM brand_links WHERE developer_id IN (?) AND prev_group_id IS NOT NULL
       UNION SELECT group_id FROM developers WHERE id IN (?) AND group_id IS NOT NULL`,
      [DEV_IDS, DEV_IDS, DEV_IDS],
    );
    const groupIds = groups.map((g) => Number(g.group_id)).filter(Boolean);
    await db.query("DELETE FROM rera_registrations WHERE rera_id LIKE ?", [`${RERA_PREFIX}%`]);
    await db.query("DELETE FROM brand_suggestion_dismissals WHERE developer_id IN (?)", [DEV_IDS]);
    await db.query("DELETE FROM record_history WHERE entity = 'developer' AND entity_id IN (?)", [DEV_IDS.map(String)]);
    await db.query("DELETE FROM developers WHERE id IN (?)", [DEV_IDS]); // cascades brand_links
    if (groupIds.length) {
      // Only groups that no other promoter belongs to (the E2E DB has none otherwise, but stay safe).
      await db.query(
        "DELETE FROM developer_groups WHERE id IN (?) AND NOT EXISTS (SELECT 1 FROM developers d WHERE d.group_id = developer_groups.id)",
        [groupIds],
      ); // cascades brand_groups
    }
    await db.query("DELETE FROM audit_log WHERE action LIKE 'brand.%'");
  } finally {
    await db.end();
  }
}

test.afterAll(cleanup);

test.beforeAll(async () => {
  await cleanup(); // in case an earlier run was interrupted before afterAll
  const db = await createConnection(E2E_DATABASE_URL);
  const [[src]] = await db.query<RowDataPacket[]>("SELECT id FROM sources ORDER BY id LIMIT 1");
  let n = 0;
  for (const [id, name, projects] of DEVS) {
    await db.query("INSERT IGNORE INTO developers (id, legal_name, normalized_name, slug) VALUES (?, ?, ?, ?)", [id, name, `e2e ${name}`.toLowerCase(), `e2e-brand-${id}`]);
    for (const p of projects) {
      n++;
      await db.query(
        "INSERT IGNORE INTO rera_registrations (rera_id, registered_name, status, source_id, snapshot_as_of, developer_id) VALUES (?, ?, 'ongoing', ?, CURDATE(), ?)",
        [`${RERA_PREFIX}${String(n).padStart(4, "0")}`, p, src.id, id],
      );
    }
  }
  await db.end();
});

test("editor confirms a brand suggestion, sees the brand, and can unlink with an audit trail", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, E2E_ADMIN_EMAIL);

  await page.goto("/admin/promoters");
  await expect(page.getByRole("link", { name: /brands and suggestions/i })).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, "admin-promoters-1440.png"), fullPage: false });

  await page.goto("/admin/promoters/brands");
  const marathon = page.locator("li", { has: page.getByText("Same first word") }).filter({ hasText: "Marathon" }).first();
  await expect(marathon).toBeVisible();
  await expect(page.getByText(/SHREE SAI/)).toHaveCount(0); // stop words are never suggested
  await page.screenshot({ path: path.join(SHOTS, "admin-brands-suggestions-1440.png"), fullPage: true });

  const table = page.getByRole("table", { name: /brands and their linked promoters/i });
  await marathon.getByRole("button", { name: /confirm all/i }).click();
  await expect(table.getByRole("link", { name: "MARATHON NEXTEGEN REALTY LTD", exact: true })).toBeVisible();

  // Piramal SPVs: confirm the project-name suggestion
  const piramal = page.locator("li", { has: page.getByText("Projects carry the brand") }).filter({ hasText: "Piramal" }).first();
  await piramal.getByRole("button", { name: /confirm all/i }).click();
  await expect(table.getByRole("link", { name: "Glider Buildcon Realtors Private Limited", exact: true })).toBeVisible();

  await page.reload();
  // Linked SPVs are not suggested again.
  await expect(page.locator("li", { has: page.getByText("Projects carry the brand") }).filter({ hasText: "Piramal" })).toHaveCount(0);
  await expect(table.getByRole("link", { name: "MARATHON NEXTEGEN REALTY LTD", exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, "admin-brands-linked-1440.png"), fullPage: true });

  // Reversible: unlink one promoter
  page.once("dialog", (d) => d.accept());
  await table.getByRole("button", { name: /unlink marathon nextegen realty ltd/i }).click();
  await expect(table.getByRole("link", { name: "MARATHON NEXTEGEN REALTY LTD", exact: true })).toHaveCount(0);

  const db = await createConnection(E2E_DATABASE_URL);
  const [audit] = await db.query<RowDataPacket[]>("SELECT action FROM audit_log WHERE action LIKE 'brand.%' ORDER BY id");
  const actions = audit.map((a) => a.action);
  expect(actions).toContain("brand.create");
  expect(actions).toContain("brand.link");
  expect(actions).toContain("brand.unlink");
  const [[d]] = await db.query<RowDataPacket[]>("SELECT group_id FROM developers WHERE id = 900003");
  expect(d.group_id).toBeNull();
  const [[same]] = await db.query<RowDataPacket[]>("SELECT COUNT(DISTINCT group_id) n FROM developers WHERE id IN (900001, 900002, 900004)");
  expect(Number(same.n)).toBe(1);
  await db.end();
});
