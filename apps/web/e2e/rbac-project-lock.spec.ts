import { expect, test, type APIRequestContext } from "@playwright/test";
import { LOCK_SEED, seedLockProjects, signInAs, unpublishLockProjects } from "./helpers";

/**
 * Project-page lock (plan F1/F2, acceptance "rbac" 2–5): with no public-access rules, anonymous visitors get the header,
 * the overview and key facts without address/location, and the MahaRERA registration card; every other module is a
 * locked placeholder and none of its data is in the HTML or the RSC payload. Staff see everything and no enquiry form.
 */

test.describe.configure({ mode: "serial" });

const S = LOCK_SEED;
const PATH = `/projects/${S.a.slug}`;

test.beforeAll(async () => {
  await seedLockProjects();
});
test.afterAll(async () => {
  await unpublishLockProjects();
});

/** Strings that must never reach a public visitor by default (HTML and RSC payload). */
const LEAKS: (string | RegExp)[] = [
  "/api/admin/dd/files", '"lat":', "GeoCoordinates", "data-project-address", "Overall risk band", "Data coverage",
  /\bDIN\b/, /\bCTS\b/, "survey", "maplibre", 'm-land"', S.cts, S.din, S.street, S.pendingCase,
  String(S.a.lat.toFixed(5)), String(S.a.lng.toFixed(5)), "U45200MH2001PTC777001", "2,345.60",
];

async function fetchBoth(request: APIRequestContext, path: string) {
  const html = await (await request.get(path)).text();
  const rsc = await (await request.get(path, { headers: { RSC: "1" } })).text();
  return { html, rsc };
}

function expectNoLeaks(body: string, label: string) {
  for (const leak of LEAKS) {
    if (typeof leak === "string") expect(body.includes(leak), `${label} must not contain ${leak}`).toBe(false);
    else expect(leak.test(body), `${label} must not match ${leak}`).toBe(false);
  }
}

test("anonymous: HTML and RSC payload carry no locked data; public facts, Locked markers and the enquiry form remain", async ({ request }) => {
  const { html, rsc } = await fetchBoth(request, PATH);
  expectNoLeaks(html, "HTML");
  expectNoLeaks(rsc, "RSC");
  for (const body of [html, rsc]) {
    expect(body).toContain("MahaRERA");
    expect(body).toContain(S.a.rera);
    expect(body).toContain("Locked");
  }
  expect(html).toContain('id="enquire"');
  // One Locked marker per locked nav item (15 modules), in the rail and in the mobile chip bar.
  expect(html.match(/\(Locked\)/g)?.length ?? 0).toBeGreaterThanOrEqual(15);
  // Public structured data: no geo, street or postcode; the area stays.
  const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]).join("\n");
  expect(ld).not.toMatch(/GeoCoordinates|streetAddress|postalCode|latitude/);
  expect(ld).toContain("Residence");
});

test("anonymous page: locked modules are placeholders with a sign-in link back to the project", async ({ page }) => {
  await page.goto(PATH);
  await expect(page.locator("[data-module]")).toHaveCount(1);
  await expect(page.locator("[data-locked]")).toHaveCount(15);
  await expect(page.locator("[data-project-area]")).toBeVisible();
  await expect(page.locator("#facts")).toBeVisible();
  await expect(page.locator("#regs-section")).toContainText(S.a.rera);
  // Units are public by default.
  await expect(page.locator("main > header")).toContainText(S.a.units.toLocaleString("en-IN"));
  const signIn = page.locator('[data-locked="m-land-locked"]').getByRole("link", { name: "Sign in" });
  await expect(signIn).toHaveAttribute("href", `/login?next=${encodeURIComponent(PATH)}`);
  await expect(page.getByRole("navigation", { name: "Dossier sections" }).locator('a[href="#m-land-locked"]').first()).toBeAttached();
  await expect(page.locator("#enquire")).toBeVisible();
});

test("signing in from a locked module returns to the project", async ({ page }) => {
  await page.goto(PATH);
  await page.locator('[data-locked="m-land-locked"]').getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveURL(new RegExp(`/login\\?next=`));
  await signInAs(page, "agent", PATH);
  await expect(page.locator("#m-land")).toContainText(S.cts);
});

for (const role of ["agent", "admin"] as const) {
  test(`${role}: every module with its data, no enquiry form or mobile enquire bar`, async ({ page }) => {
    await signInAs(page, role);
    await page.goto(PATH);
    await expect(page.locator("[data-locked]")).toHaveCount(0);
    await expect(page.locator("[data-module]")).toHaveCount(16);
    await expect(page.locator("#m-land")).toContainText(S.cts);
    await expect(page.locator("#m-promoter")).toContainText(S.din);
    await expect(page.locator("[data-project-address]")).toContainText(S.street);
    await expect(page.locator("#m-complaints")).toContainText(S.pendingCase);
    await expect(page.locator("#enquire")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /enquire/i })).toHaveCount(0);
    const html = await page.content();
    expect(html).not.toContain('id="enquire"');
  });
}

// Buyers no longer sign in (staff-only login, 2026-12-16; see mpin.spec "a buyer account cannot sign in"), so the
// "signed-in buyer sees the public view" case is the anonymous case above.
