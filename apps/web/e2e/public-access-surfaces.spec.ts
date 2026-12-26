import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { LOCK_SEED, seedLockProjects, signInAs, unpublishLockProjects, type E2ERole } from "./helpers";

/**
 * The public-access policy on every surface outside the project page (owner decision 2026-11-24, lib/access
 * "list surfaces"): explore list + map JSON, popup cards, search suggestions, /projects, /compare, the developer
 * page and the home page's server data. Anonymous visitors and signed-in buyers ('user') must never receive a
 * locked value in HTML, the RSC payload or JSON; an agent receives everything. E2E database only; every rule this
 * spec sets is reset at the end of its test.
 */

test.describe.configure({ mode: "serial" });

const S = LOCK_SEED;
const Q = encodeURIComponent("E2E Lock");
/** A map box around both seeded projects (under the 1.5 degree bbox limit). */
const BOX = "72.80000,19.10000,72.90000,19.20000";
const DEV = "e2e-lock-developers";
let aId = 0;
let bId = 0;

type Card = { slug: string; address: string | null; pincode: string | null; accuracyM: number | null; totalUnits: number | null; lat: number | null };
type Feature = { id: number; properties: { slug: string; addr?: string | null; acc?: number | null; units?: number | null } };

/** A body as one string: HTML plus the RSC payload for pages, the JSON text for APIs. */
async function body(req: APIRequestContext, path: string): Promise<string> {
  const res = await req.get(path);
  expect(res.status(), path).toBe(200);
  const text = await res.text();
  if (path.startsWith("/api/")) return text;
  const rsc = await (await req.get(path, { headers: { RSC: "1" } })).text();
  return `${text}\n${rsc}`;
}

async function json<T>(req: APIRequestContext, path: string): Promise<{ data: T; headers: Record<string, string> }> {
  const res = await req.get(path);
  expect(res.status(), path).toBe(200);
  return { data: (await res.json()) as T, headers: res.headers() };
}

/** Every surface with project data (outside /projects/[slug]). */
const surfaces = () => [
  `/api/projects?q=${Q}&status=`,
  `/api/projects/map?bbox=${BOX}`,
  `/api/projects/map/cards?ids=${aId},${bId}`,
  `/api/search/suggest?q=${Q}`,
  `/?q=${Q}`,
  `/projects?q=${Q}`,
  `/compare?p=${S.a.slug},${S.b.slug}`,
  `/developers/${DEV}`,
];

/** A request context for each viewer: anonymous (`request` fixture), a signed-in buyer, or an agent. */
async function viewer(page: Page, request: APIRequestContext, who: "anonymous" | E2ERole): Promise<APIRequestContext> {
  if (who === "anonymous") return request;
  await page.context().clearCookies();
  await signInAs(page, who);
  return page.request;
}

/** Adds a per-project override on the admin project page (admin must be signed in on `page`). */
async function override(page: Page, projectId: number, key: string, to: "Locked" | "Public") {
  await page.goto(`/admin/projects/${projectId}#public-access`);
  const add = page.locator("[data-public-access-panel] [data-add-override]");
  await add.getByLabel("Section or field").selectOption(key);
  await add.getByRole("radio", { name: to }).check();
  await add.getByRole("button", { name: "Add override" }).click();
  await expect(page.locator(`[data-public-access-panel] [data-override="${key}"]`)).toBeVisible({ timeout: 30_000 });
}

async function inherit(page: Page, projectId: number, key: string) {
  await page.goto(`/admin/projects/${projectId}#public-access`);
  await page.locator(`[data-override="${key}"]`).getByRole("button", { name: /^Inherit global/ }).click();
  await expect(page.locator(`[data-public-access-panel] [data-override="${key}"]`)).toHaveCount(0, { timeout: 30_000 });
}

/** Sets a global field rule on /admin/public-access (fields sit in a collapsed <details> per section). */
async function setGlobalField(page: Page, section: string, key: string, to: "locked" | "reset") {
  await page.goto("/admin/public-access");
  const fields = page.locator(`[data-access-fields="${section}"]`);
  if (!(await fields.evaluate((d) => (d as HTMLDetailsElement).open))) await fields.locator("summary").click();
  const row = page.locator(`[data-access-item="${key}"]`);
  if (to === "reset") await row.getByRole("button", { name: /^Reset to default/ }).click();
  else await row.getByRole("button", { name: /^Lock/ }).click();
  await expect(row.getByRole("status")).toContainText(/is now|No change/, { timeout: 30_000 });
}

test.beforeAll(async () => {
  ({ aId, bId } = await seedLockProjects());
});

test.afterAll(async () => {
  await unpublishLockProjects();
});

test("defaults: no surface gives anonymous visitors or buyers the street address, PIN code or location accuracy", async ({ page, request }) => {
  for (const who of ["anonymous"] as const) {
    const req = await viewer(page, request, who);
    for (const path of surfaces()) {
      const b = await body(req, path);
      expect(b, `${who} ${path}`).not.toContain(S.street);
      expect(b, `${who} ${path}`).not.toMatch(/"accuracyM":\s*50|"acc":\s*50/);
    }
    const list = await json<{ items: Card[] }>(req, `/api/projects?q=${Q}&status=`);
    const a = list.data.items.find((i) => i.slug === S.a.slug)!;
    expect(a).toMatchObject({ address: null, pincode: null, accuracyM: null, totalUnits: S.a.units });
    expect(a.lat).toBeCloseTo(S.a.lat, 4); // site-wide pins stay public (owner decision)
    expect(list.headers["cache-control"]).toContain("public");
    const sug = await json<{ items: Array<{ kind: string; label: string; sub: string }> }>(req, `/api/search/suggest?q=${Q}`);
    expect(sug.data.items.filter((i) => i.kind === "project").length).toBeGreaterThan(0);
  }
});

test("defaults: an agent gets the address, accuracy and a non-shared-cacheable response", async ({ page, request }) => {
  const req = await viewer(page, request, "agent");
  for (const path of [`/api/projects?q=${Q}&status=`, `/api/projects/map?bbox=${BOX}`, `/api/projects/map/cards?ids=${aId},${bId}`, `/?q=${Q}`, `/projects?q=${Q}`]) {
    expect(await body(req, path), path).toContain(S.street);
  }
  const list = await json<{ items: Card[] }>(req, `/api/projects?q=${Q}&status=`);
  expect(list.data.items.find((i) => i.slug === S.a.slug)).toMatchObject({ pincode: "400064", accuracyM: 50 });
  expect(list.headers["cache-control"]).toBe("private, no-store");
  const cards = await json<{ features: Feature[] }>(req, `/api/projects/map/cards?ids=${aId}`);
  expect(cards.data.features[0].properties.acc).toBe(50);
  const sug = await json<{ items: Array<{ kind: string; label: string; sub: string }> }>(req, `/api/search/suggest?q=${Q}`);
  expect(sug.data.items.find((i) => i.kind === "project" && i.label === S.a.name)?.sub ?? "").not.toBe("");
});

test("developer page: company registry/directors and court records follow m-promoter / m-legal + m-insolvency", async ({ page, request }) => {
  for (const who of ["anonymous"] as const) {
    const req = await viewer(page, request, who);
    const b = await body(req, `/developers/${DEV}`);
    expect(b, who).toContain("data-locked-section");
    expect(b, who).toContain("Company registry and directors");
    expect(b, who).not.toContain("Current directors and designated partners");
  }
  const req = await viewer(page, request, "agent");
  expect(await body(req, `/developers/${DEV}`)).not.toContain("data-locked-section");
});

test("public visitors cannot page through the whole list; staff can", async ({ page, request }) => {
  const anon = await request.get("/api/projects?status=&page=51");
  expect(anon.headers()["x-result-capped"]).toBe("1");
  expect(((await anon.json()) as { items: unknown[] }).items).toEqual([]);
  const full = await request.get("/api/projects/map");
  expect(((await full.json()) as { features: unknown[] }).features.length).toBeLessThanOrEqual(100);
  // A 4-degree `view` covers the whole MMR: full cards stay capped whatever box is sent (review 2026-11-24).
  const wide = await request.get("/api/projects/map?view=72,18.3,74,20.3");
  expect(((await wide.json()) as { features: unknown[] }).features.length).toBeLessThanOrEqual(100);
  // Slim pins (header fields only): every located project in one response, owner request 2026-12-26, with an ETag
  // so a cached copy is revalidated with a 304.
  const allPins = await request.get("/api/projects/map?slim=1");
  expect(((await allPins.json()) as { features: unknown[] }).features.length).toBeGreaterThan(0);
  const etag = allPins.headers()["etag"];
  expect(etag).toBeTruthy();
  expect((await request.get("/api/projects/map?slim=1", { headers: { "If-None-Match": etag } })).status()).toBe(304);
  // HTML lists stop at page 50 too.
  for (const path of ["/projects?page=900", "/developers/" + DEV + "?all=1&page=51"]) {
    const html = await (await request.get(path)).text();
    expect(html, path).toContain('data-list-limit="depth"');
    expect(html, path).not.toContain("data-project-card");
  }
  const req = await viewer(page, request, "agent");
  expect((await req.get("/api/projects?status=&page=51")).headers()["x-result-capped"]).toBeUndefined();
  expect(await (await req.get("/projects?page=900")).text()).not.toContain('data-list-limit="depth"');
  expect(((await (await req.get("/api/projects/map?slim=1")).json()) as { features: unknown[] }).features.length).toBeGreaterThan(0);
});

test("the PIN-code locality filter and the address search cannot reveal a locked address", async ({ request }) => {
  // Anonymous, default policy (header.address locked): ?locality= is ignored and a PIN-code search finds nothing by PIN.
  const all = await json<{ items: Card[]; total: number }>(request, `/api/projects?q=${Q}&status=`);
  const byPin = await json<{ items: Card[]; total: number }>(request, `/api/projects?q=${Q}&status=&locality=400001`);
  expect(byPin.data.total).toBe(all.data.total);
  expect(all.data.items.every((i) => i.pincode === null)).toBe(true);
});

test("a per-project unit lock hides that project's units on every surface, for anonymous visitors and buyers only", async ({ page, request }) => {
  await signInAs(page, "admin");
  await override(page, aId, "facts.units", "Locked");
  try {
    const shown = (n: number) => n.toLocaleString("en-IN");
    for (const who of ["anonymous"] as const) {
      const req = await viewer(page, request, who);
      const list = await json<{ items: Card[] }>(req, `/api/projects?q=${Q}&status=`);
      expect(list.data.items.find((i) => i.slug === S.a.slug)?.totalUnits).toBeNull();
      expect(list.data.items.find((i) => i.slug === S.b.slug)?.totalUnits).toBe(S.b.units); // other project unaffected
      const cards = await json<{ features: Feature[] }>(req, `/api/projects/map/cards?ids=${aId}`);
      expect(cards.data.features[0].properties.units).toBeNull();
      for (const path of [`/api/projects/map?bbox=${BOX}`, `/compare?p=${S.a.slug},${S.b.slug}`, `/projects?q=${Q}`, `/?q=${Q}`]) {
        const b = await body(req, path);
        expect(b, `${who} ${path}`).not.toContain(shown(S.a.units));
        expect(b, `${who} ${path}`).not.toMatch(new RegExp(`"(units|totalUnits)":\\s*${S.a.units}\\b`));
      }
    }
    const req = await viewer(page, request, "agent");
    expect(await body(req, `/compare?p=${S.a.slug},${S.b.slug}`)).toContain(shown(S.a.units));
    const list = await json<{ items: Card[] }>(req, `/api/projects?q=${Q}&status=`);
    expect(list.data.items.find((i) => i.slug === S.a.slug)?.totalUnits).toBe(S.a.units);
  } finally {
    await page.context().clearCookies();
    await signInAs(page, "admin");
    await inherit(page, aId, "facts.units");
  }
});

test("a global unit lock also drops the unit filter, the unit total and the unit sort for the public", async ({ page, request }) => {
  await signInAs(page, "admin");
  await setGlobalField(page, "facts", "facts.units", "locked");
  try {
    for (const who of ["anonymous"] as const) {
      const req = await viewer(page, request, who);
      // minUnits=5000 would reveal that only Beta (5,823) has 5,000+ units: for the public the filter is ignored.
      const f = await json<{ items: Card[] }>(req, `/api/projects?q=${Q}&status=&minUnits=5000`);
      expect(f.data.items.map((i) => i.slug).sort()).toEqual([S.a.slug, S.b.slug].sort());
      expect(f.data.items.every((i) => i.totalUnits === null)).toBe(true);
      const dev = await body(req, `/developers/${DEV}`);
      expect(dev).not.toContain((S.a.units + S.b.units).toLocaleString("en-IN"));
      expect(dev).toContain("Locked");
    }
    const req = await viewer(page, request, "agent");
    const f = await json<{ items: Card[] }>(req, `/api/projects?q=${Q}&status=&minUnits=5000`);
    expect(f.data.items.map((i) => i.slug)).toEqual([S.b.slug]);
    expect(await body(req, `/developers/${DEV}`)).toContain((S.a.units + S.b.units).toLocaleString("en-IN"));
  } finally {
    await page.context().clearCookies();
    await signInAs(page, "admin");
    await setGlobalField(page, "facts", "facts.units", "reset");
  }
});

test("a locked map pin is not sent to the public (slim pins, full cards, popup cards, list coordinates)", async ({ page, request }) => {
  await signInAs(page, "admin");
  await override(page, aId, "lists.mapPins", "Locked");
  try {
    for (const who of ["anonymous"] as const) {
      const req = await viewer(page, request, who);
      const slim = await json<{ features: Feature[] }>(req, `/api/projects/map?slim=1&view=${BOX}`);
      const slugs = slim.data.features.map((f) => f.properties.slug);
      expect(slugs).not.toContain(S.a.slug);
      expect(slugs).toContain(S.b.slug);
      const full = await json<{ features: Feature[] }>(req, `/api/projects/map?bbox=${BOX}`);
      expect(full.data.features.map((f) => f.properties.slug)).not.toContain(S.a.slug);
      const cards = await json<{ features: Feature[] }>(req, `/api/projects/map/cards?ids=${aId}`);
      expect(cards.data.features).toEqual([]);
      const list = await json<{ items: Card[] }>(req, `/api/projects?q=${Q}&status=`);
      expect(list.data.items.find((i) => i.slug === S.a.slug)?.lat).toBeNull();
      expect(await body(req, `/api/projects/map?slim=1&view=${BOX}`)).not.toContain(String(S.a.lat));
    }
    const req = await viewer(page, request, "agent");
    const slim = await json<{ features: Feature[] }>(req, `/api/projects/map?slim=1&view=${BOX}`);
    expect(slim.data.features.map((f) => f.properties.slug)).toContain(S.a.slug);
  } finally {
    await page.context().clearCookies();
    await signInAs(page, "admin");
    await inherit(page, aId, "lists.mapPins");
  }
});

test("the new map-pin key shows on /admin/public-access as a sensitive, public-by-default field", async ({ page }) => {
  await signInAs(page, "admin");
  await page.goto("/admin/public-access");
  const row = page.locator('[data-access-item="lists.mapPins"]');
  await expect(row).toContainText("Sensitive");
  await expect(row).toContainText("Default: public");
  await expect(page.locator('[data-access-item="lists"]')).toContainText("Fixed: always public");
});
