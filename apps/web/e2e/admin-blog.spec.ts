import { expect, test } from "@playwright/test";
import { signInAs } from "./helpers";

// The post is scheduled far ahead, so the public blog stays empty for the other specs that run at the same time.
test("editor writes, previews, schedules, duplicates and deletes a post", async ({ page }, info) => {
  const slug = `e2e-${info.project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${Date.now()}`;
  await signInAs(page, "editor", "/admin/content/blog");
  await page.getByRole("link", { name: "New post" }).click();
  await page.getByLabel("Title", { exact: true }).fill(`Post ${slug}`);
  await page.getByLabel("Slug").fill(slug);
  await page.getByLabel("Category").selectOption("Buyer guides");
  await page.getByLabel("Tags").fill("one, two");

  const body = page.getByLabel("Body (Markdown)");
  await body.fill("words");
  await body.selectText();
  await page.getByRole("button", { name: "Bold" }).click();
  await expect(body).toHaveValue("**words**");
  await body.fill("# Costs\n\n| Item | Cost |\n|---|---:|\n| Fee | 5 |");
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(page.locator("[data-live-preview]").getByRole("cell", { name: "Fee" })).toBeVisible();

  await page.getByLabel("Status").selectOption("published");
  await page.getByLabel("Published date").fill("2099-01-01");
  await page.getByRole("button", { name: "Save post" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Post saved." })).toBeVisible();
  expect((await page.request.get(`/blog/${slug}`)).status()).toBe(404);

  await page.goto(`/admin/content/blog?q=${slug}`);
  const row = page.locator(`[data-post-row="${slug}"]`);
  await expect(row.getByText("Scheduled")).toBeVisible();
  await row.getByRole("button", { name: /Unpublish/ }).click();
  await expect(row.getByText("Draft")).toBeVisible();
  await row.getByRole("button", { name: /Duplicate/ }).click();
  await expect(page.getByLabel("Slug")).toHaveValue(`${slug}-copy`);
  for (const s of [`${slug}-copy`, slug]) {
    await page.goto(`/admin/content/blog?q=${slug}`);
    await page.locator(`[data-post-row="${s}"]`).getByRole("link", { name: `Post ${slug}` }).first().click();
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "Delete post" }).click();
    await expect(page.getByText("Post deleted.")).toBeVisible();
  }
});
