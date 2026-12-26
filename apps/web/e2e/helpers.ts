import { expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createConnection, type ResultSetHeader, type RowDataPacket } from "../src/lib/pg-compat";
import { hashMpin } from "../src/lib/mpin";
import { DEV_LOG, E2E_ADMIN_EMAIL, E2E_DATABASE_URL, E2E_TEST_MPIN } from "../playwright.config";

export type E2ERole = "user" | "agent" | "editor" | "admin";

export function latestCodeFor(email: string): string | null {
  const log = readFileSync(DEV_LOG, "utf8");
  const blocks = log.split("[mail:dev-console]").filter((b) => b.includes(`To: ${email}`));
  return blocks.at(-1)?.match(/Your sign-in code is (\d{6})/)?.[1] ?? null;
}

/**
 * Ensures `email` has an account with the test MPIN. New accounts get `role` (default 'user'); existing roles are kept
 * unless `role` is passed explicitly (then the account is set to that role: E2E database only).
 */
export async function ensureMpinUser(email: string, role?: E2ERole) {
  const conn = await createConnection(E2E_DATABASE_URL);
  try {
    await conn.query(
      `INSERT INTO users (email, role, mpin_hash, mpin_set_at) VALUES (?, ?, ?, UTC_TIMESTAMP())
       ON DUPLICATE KEY UPDATE mpin_hash = COALESCE(mpin_hash, VALUES(mpin_hash)), mpin_set_at = COALESCE(mpin_set_at, VALUES(mpin_set_at))`,
      [email, role ?? "user", await hashMpin(E2E_TEST_MPIN)],
    );
    if (role) await conn.query("UPDATE users SET role = ?, is_active = 1, must_change_mpin = 0 WHERE email = ?", [role, email]);
  } finally {
    await conn.end();
  }
}

/**
 * Signs in by email + MPIN (test PIN). Does not use the email-code flow, so it never touches the per-email OTP cap;
 * that flow is covered once, in phase1.spec.ts. The E2E admin is seeded by global-setup.ts.
 * Lands on the role's home (/admin for staff, /account for buyers), or on `next` when given.
 */
export async function signIn(page: Page, email: string, opts: { role?: E2ERole; next?: string } = {}) {
  await ensureMpinUser(email, opts.role);
  await page.goto(opts.next ? `/login?next=${encodeURIComponent(opts.next)}` : "/login");
  await page.getByRole("radio", { name: "Email" }).check({ force: true });
  await page.locator("#mpin-identifier").fill(email);
  await page.getByLabel("MPIN", { exact: true }).fill(E2E_TEST_MPIN);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  if (opts.next) await expect(page).toHaveURL(new RegExp(`${opts.next.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`), { timeout: 30_000 });
  else await expect(page).toHaveURL(/\/(account|admin)$/, { timeout: 30_000 });
}

/** A staff or buyer account for role-based specs (one per role, reused across runs; E2E database only). */
export const E2E_ROLE_EMAIL: Record<E2ERole, string> = {
  user: "e2e-buyer@example.test",
  agent: "e2e-agent@example.test",
  editor: "e2e-editor@example.test",
  admin: E2E_ADMIN_EMAIL,
};

export async function signInAs(page: Page, role: E2ERole, next?: string) {
  await signIn(page, E2E_ROLE_EMAIL[role], { role: role === "admin" ? undefined : role, next });
}

/* ------------------------------------------------------------------ project-page lock fixtures (rbac specs) */

/**
 * Two published projects with distinctive values (so a leak is easy to grep for), a MahaRERA registration each, land,
 * address and director rows, and a pending complaint on the first. E2E database only; idempotent. Public-access rules
 * for these projects from an earlier run are cleared first (test data only).
 */
export const LOCK_SEED = {
  a: { rera: "P51800096601", slug: "e2e-lock-alpha-p51800096601", name: "E2E Lock Alpha", units: 4371, lat: 19.123457, lng: 72.834561 },
  b: { rera: "P51800096602", slug: "e2e-lock-beta-p51800096602", name: "E2E Lock Beta", units: 5823, lat: 19.143457, lng: 72.854561 },
  cts: "CTS-E2E-7781",
  din: "09990001",
  street: "Lockwood Lane",
  pendingCase: "CC00600E2E7701",
} as const;

export async function seedLockProjects(): Promise<{ aId: number; bId: number }> {
  const c = await createConnection(E2E_DATABASE_URL);
  const S = LOCK_SEED;
  const reras = [S.a.rera, S.b.rera];
  const slugs = [S.a.slug, S.b.slug];
  try {
    await c.query("DELETE FROM public_access_rules WHERE project_id IN (SELECT id FROM projects WHERE slug IN (?))", [slugs]).catch(() => {});
    await c.query("DELETE FROM litigation WHERE rera_id IN (?)", [reras]);
    await c.query("DELETE FROM rera_promoter_persons WHERE rera_id IN (?)", [reras]);
    await c.query("DELETE FROM rera_project_details WHERE rera_id IN (?)", [reras]);
    await c.query("DELETE FROM rera_registrations WHERE rera_id IN (?)", [reras]);
    await c.query("DELETE FROM projects WHERE slug IN (?)", [slugs]);
    await c.query("DELETE FROM developers WHERE slug = 'e2e-lock-developers'");
    const [dev] = await c.query<ResultSetHeader>(
      "INSERT INTO developers (legal_name, normalized_name, slug, cin_or_llpin) VALUES ('E2E LOCK DEVELOPERS PRIVATE LIMITED', 'E2E LOCK DEVELOPERS', 'e2e-lock-developers', 'U45200MH2001PTC777001')",
    );
    const [[src]] = await c.query<RowDataPacket[]>("SELECT id FROM sources WHERE code = 'askrera_maharera_projects'");
    const ids: number[] = [];
    for (const p of [S.a, S.b]) {
      const [r] = await c.query<ResultSetHeader>(
        `INSERT INTO projects (slug, seed_rera_id, name, developer_id, address, pincode, is_published, derived_status, latest_completion, total_units,
                               lat, lng, location_status, location_accuracy_m)
         VALUES (?, ?, ?, ?, ?, '400064', 1, 'ongoing', '2028-06-30', ?, ?, ?, 'geocoded', 50)`,
        [p.slug, p.rera, p.name, dev.insertId, `12 ${S.street}, Malad West`, p.units, p.lat, p.lng],
      );
      ids.push(r.insertId);
      await c.query(
        `INSERT INTO rera_registrations (rera_id, project_id, developer_id, registered_name, promoter_name_raw, status, source_id, snapshot_as_of, registration_date, original_completion, proposed_completion, total_units)
         VALUES (?, ?, ?, ?, 'E2E LOCK DEVELOPERS PRIVATE LIMITED', 'ongoing', ?, '2026-11-14', '2023-01-10', '2028-06-30', '2028-06-30', ?)`,
        [p.rera, r.insertId, dev.insertId, p.name.toUpperCase(), src.id, p.units],
      );
      await c.query(
        `INSERT INTO rera_project_details (rera_id, cts_survey_no, land_area_sqm, litigation_declared, project_status_text, address_line, street, village, pincode, latitude, longitude)
         VALUES (?, ?, 2345.6, 0, 'New Project', ?, ?, 'Malad', '400064', ?, ?)`,
        [p.rera, S.cts, `Plot 12, ${S.street}`, S.street, p.lat, p.lng],
      );
      await c.query("INSERT INTO rera_promoter_persons (rera_id, name, designation, din) VALUES (?, 'E2E Director One', 'Director', ?)", [p.rera, S.din]);
    }
    await c.query(
      `INSERT INTO litigation (rera_id, forum, case_no, parties, status, match_method, match_confidence, review_status, entry_kind, summary)
       VALUES (?, 'maharera_complaint', ?, 'A Buyer vs E2E Lock Developers', 'Hearing scheduled', 'rera_no', 1, 'pending', 'project_file', 'Complaint (delay)')`,
      [S.a.rera, S.pendingCase],
    );
    return { aId: ids[0], bId: ids[1] };
  } finally {
    await c.end();
  }
}

/** Takes the lock fixtures off the public site again (other specs count published projects). */
export async function unpublishLockProjects() {
  const c = await createConnection(E2E_DATABASE_URL);
  try {
    await c.query("UPDATE projects SET is_published = 0 WHERE slug IN (?)", [[LOCK_SEED.a.slug, LOCK_SEED.b.slug]]);
  } finally {
    await c.end();
  }
}
