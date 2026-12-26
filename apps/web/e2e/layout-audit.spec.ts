import { expect, test, type Page } from "@playwright/test";
import { LOCK_SEED, seedLockProjects, signInAs, unpublishLockProjects } from "./helpers";

/**
 * Owner report 2026-12-16: "design is broken in tablet and mobile, it should show full details". Every key page must fit
 * the screen width (no sideways scrolling of the whole page) on phones and tablets. Wide tables may scroll inside their
 * own box. Screenshots go to test-results/layout/ for a visual check.
 */
const WIDTHS = [360, 412, 768, 1024];
const PUBLIC = ["/", "/projects", "/consultation", "/saved", "/login", "/builders", "/areas", "/compare", "/contact"];
const STAFF = ["/admin", "/admin/projects", "/admin/leads", "/admin/leads/board", "/admin/follow-ups", "/admin/users", "/admin/enquiries", "/admin/launch", "/admin/projects/new", "/account/security"];

test.describe.configure({ mode: "serial" });
test.use({ viewport: { width: 1280, height: 900 } });
// Widths are set per page here, so one browser project is enough.
test.beforeEach(({}, info) => test.skip(info.project.name !== "desktop", "desktop project sets its own widths"));

let projectId = 0;
test.beforeAll(async () => {
  projectId = (await seedLockProjects()).aId;
});
// The seeded projects are published with pins; unpublish them so later specs' map counts are unaffected.
test.afterAll(async () => {
  await unpublishLockProjects();
});

/** Elements wider than the viewport that are not inside a horizontally scrollable box. */
async function overflow(page: Page) {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const out: string[] = [];
    if (document.documentElement.scrollWidth > vw + 1) out.push(`page scrollWidth ${document.documentElement.scrollWidth} > ${vw}`);
    for (const el of Array.from(document.body.querySelectorAll<HTMLElement>("*"))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.right <= vw + 1) continue;
      let p: HTMLElement | null = el.parentElement, clipped = false;
      while (p && p !== document.body) {
        const cs = getComputedStyle(p);
        if (/(auto|scroll|hidden|clip)/.test(cs.overflowX) || cs.position === "fixed") { clipped = true; break; }
        p = p.parentElement;
      }
      if (clipped || getComputedStyle(el).position === "fixed" || el.closest("[aria-hidden=true], .maplibregl-map, dialog:not([open]), .sr-only")) continue;
      out.push(`${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}.${String(el.className).slice(0, 60)} right=${Math.round(r.right)}`);
      if (out.length > 8) break;
    }
    if (out.length === 1 && out[0].startsWith("page")) {
      // Nothing obvious: name the elements reaching furthest right, to make the cause findable.
      const far = Array.from(document.body.querySelectorAll<HTMLElement>("*"))
        .map((el) => ({ el, r: el.getBoundingClientRect().right }))
        .filter((x) => x.r > vw + 1 && Math.abs(x.r - document.documentElement.scrollWidth) < 4)
        .sort((a, b) => b.r - a.r)
        .slice(0, 4)
        .map(({ el, r }) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}.${String(el.className).slice(0, 50)} pos=${getComputedStyle(el).position} right=${Math.round(r)} in=${el.parentElement?.tagName.toLowerCase()}.${String(el.parentElement?.className).slice(0, 40)}`);
      out.push(...far);
    }
    return out;
  });
}

async function audit(page: Page, path: string, w: number, problems: string[]) {
  await page.setViewportSize({ width: w, height: w < 700 ? 800 : 1000 });
  await page.goto(path, { waitUntil: "load" });
  await page.waitForTimeout(400);
  const o = await overflow(page);
  if (o.length) problems.push(`${path} @${w}px: ${o.join(" | ")}`);
  await page.screenshot({ path: `test-results/layout/${w}${path.replace(/[/?=&]+/g, "_") || "_home"}.png`, fullPage: false });
}

test("public pages fit phones and tablets", async ({ page }) => {
  test.setTimeout(300_000);
  const problems: string[] = [];
  for (const w of WIDTHS) for (const path of [...PUBLIC, `/projects/${LOCK_SEED.a.slug}`]) await audit(page, path, w, problems);
  expect(problems, problems.join("\n")).toEqual([]);
});

test("staff pages fit phones and tablets", async ({ page }) => {
  test.setTimeout(400_000);
  await signInAs(page, "admin");
  const problems: string[] = [];
  for (const w of WIDTHS) for (const path of [...STAFF, `/projects/${LOCK_SEED.a.slug}`, `/admin/projects/${projectId}`]) await audit(page, path, w, problems);
  expect(problems, problems.join("\n")).toEqual([]);
});
