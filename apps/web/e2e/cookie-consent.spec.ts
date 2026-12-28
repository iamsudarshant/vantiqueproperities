import { expect, test } from "@playwright/test";

/** Cookie banner: optional storage waits for a choice; the choice is kept in vp_consent and can be changed later. */
test("cookie banner: reject keeps optional storage off, settings can change the choice", async ({ page, context }) => {
  await page.goto("/");
  const consent = async () => (await context.cookies()).find((c) => c.name === "vp_consent")?.value;
  const reject = page.getByRole("button", { name: "Reject optional" }).first();
  await expect(reject).toBeVisible();
  expect(await consent()).toBeUndefined();

  await reject.click();
  await expect.poll(consent).toBe("v1.a0.p0");
  await page.reload();
  await expect(page.getByRole("button", { name: "Reject optional" })).toHaveCount(0);

  await page.goto("/cookies");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Cookie policy");
  await expect(page.locator("main")).toContainText("vp_vid");
  await page.locator("main").getByRole("button", { name: "Cookie settings" }).click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Accept all" }).click();
  await expect.poll(consent).toBe("v1.a1.p1");
  await expect(dialog).toBeHidden();
});

test("the footer links to the cookie policy", async ({ page }) => {
  await page.goto("/about");
  await page.getByRole("contentinfo").getByRole("link", { name: "Cookie policy" }).click();
  await expect(page).toHaveURL(/\/cookies$/);
});
