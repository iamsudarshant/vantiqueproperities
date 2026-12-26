import { expect, test, type Page } from "@playwright/test";
import { createConnection } from "../src/lib/pg-compat";
import { hashMpin } from "../src/lib/mpin";
import { E2E_DATABASE_URL } from "../playwright.config";

// MPIN sign-in -> admin -> change MPIN -> old PIN rejected. Made-up PINs only.
test.describe.configure({ mode: "serial" });

const EMAIL = `e2e-mpin-${Date.now()}@example.test`;
const PHONE_LOCAL = `98${String(Date.now()).slice(-8)}`;
const PIN_1 = "580412";
const PIN_2 = "902741";

const AGENT_EMAIL = `e2e-mpin-agent-${Date.now()}@example.test`;
const BUYER_EMAIL = `e2e-mpin-buyer-${Date.now()}@example.test`;

async function createUser(col: "email" | "phone", value: string, pin: string, role: "admin" | "agent" | "user" = "admin") {
  const conn = await createConnection(E2E_DATABASE_URL);
  try {
    await conn.query(`INSERT INTO users (${col}, role, mpin_hash, mpin_set_at) VALUES (?, ?, ?, UTC_TIMESTAMP())`, [value, role, await hashMpin(pin)]);
  } finally {
    await conn.end();
  }
}

async function mpinSignIn(page: Page, kind: "Email" | "Mobile", identifier: string, pin: string, next?: string) {
  await page.goto(next != null ? `/login?next=${encodeURIComponent(next)}` : "/login");
  await page.getByRole("radio", { name: kind }).check({ force: true });
  await expect(page.getByText(kind === "Email" ? "Email" : "Mobile number", { exact: true }).last()).toBeVisible();
  await page.locator("#mpin-identifier").fill(identifier);
  await page.getByLabel("MPIN", { exact: true }).fill(pin);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

test.beforeAll(async () => {
  await createUser("email", EMAIL, PIN_1);
  await createUser("phone", `+91${PHONE_LOCAL}`, PIN_1);
  await createUser("email", AGENT_EMAIL, PIN_1, "agent");
  await createUser("email", BUYER_EMAIL, PIN_1, "user");
});

test("login page: MPIN field is a labelled numeric password input with show/hide, and the email-code option remains", async ({ page }) => {
  await page.goto("/login");
  const pin = page.getByLabel("MPIN", { exact: true });
  await expect(pin).toHaveAttribute("inputmode", "numeric");
  await expect(pin).toHaveAttribute("autocomplete", "current-password");
  await expect(pin).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "Show MPIN" }).click();
  await expect(pin).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "Hide MPIN" }).click();
  await expect(pin).toHaveAttribute("type", "password");
  await page.getByRole("link", { name: /one-time code by email/i }).click();
  await expect(page.getByRole("button", { name: /email me a code/i })).toBeVisible();
});

test("wrong PIN and unknown account show the same error next to the MPIN field", async ({ page }) => {
  await mpinSignIn(page, "Email", EMAIL, "135792");
  const err = page.locator("#login-mpin-error");
  await expect(err).toBeVisible();
  const wrongText = await err.textContent();
  await expect(page.getByLabel("MPIN", { exact: true })).toHaveAttribute("aria-describedby", /login-mpin-error/);

  await mpinSignIn(page, "Email", `nobody-${Date.now()}@example.test`, "135792");
  await expect(page.locator("#login-mpin-error")).toHaveText(wrongText!);
});

test("mobile number (10 digits) + MPIN signs in to /admin", async ({ page }) => {
  await mpinSignIn(page, "Mobile", PHONE_LOCAL, PIN_1);
  await expect(page).toHaveURL(/\/admin$/, { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
});

test("email + MPIN -> /admin -> change MPIN -> old PIN rejected, new PIN works", async ({ page }) => {
  await mpinSignIn(page, "Email", EMAIL, PIN_1);
  await expect(page).toHaveURL(/\/admin$/, { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();

  await page.goto("/account/security");
  // Weak PIN is rejected with the message beside the field.
  await page.getByLabel("Current MPIN", { exact: true }).fill(PIN_1);
  await page.getByLabel("New MPIN", { exact: true }).fill("123456");
  await page.getByLabel("Confirm new MPIN", { exact: true }).fill("123456");
  await page.getByRole("button", { name: "Change MPIN" }).click();
  await expect(page.locator("#mpin-next-error")).toContainText(/sequence/i);

  await page.getByLabel("Current MPIN", { exact: true }).fill(PIN_1);
  await page.getByLabel("New MPIN", { exact: true }).fill(PIN_2);
  await page.getByLabel("Confirm new MPIN", { exact: true }).fill(PIN_2);
  await page.getByRole("button", { name: "Change MPIN" }).click();
  await expect(page.getByText(/MPIN changed/)).toBeVisible();

  await page.goto("/account/security");
  await page.getByRole("button", { name: /sign out/i }).click();
  await expect(page).toHaveURL(/localhost:\d+\/(#.*)?$/);

  await mpinSignIn(page, "Email", EMAIL, PIN_1);
  await expect(page.locator("#login-mpin-error")).toBeVisible();
  await expect(page).toHaveURL(/\/login/);

  await mpinSignIn(page, "Email", EMAIL, PIN_2);
  await expect(page).toHaveURL(/\/admin$/, { timeout: 30_000 });
});

/* Role landing and the validated return-to parameter (plan F2: safeNext(next) ?? homeForRole(role)). */
test("an MPIN agent lands on /admin; a buyer account cannot sign in (staff-only, 2026-12-16)", async ({ page, context }) => {
  await mpinSignIn(page, "Email", AGENT_EMAIL, PIN_1);
  await expect(page).toHaveURL(/\/admin$/, { timeout: 30_000 });
  await context.clearCookies();
  await mpinSignIn(page, "Email", BUYER_EMAIL, PIN_1);
  // Same generic error as a wrong PIN: the page does not reveal that the account exists.
  await expect(page.getByText(/sign-in details are not correct/i)).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
});

test("?next= returns to a same-origin page; an external or malformed next falls back to the role home", async ({ page, context }) => {
  await mpinSignIn(page, "Email", AGENT_EMAIL, PIN_1, "/projects?status=ongoing");
  await expect(page).toHaveURL(/localhost:\d+\/projects\?status=ongoing$/, { timeout: 30_000 });
  // Already signed in: /login with next goes straight there.
  await page.goto(`/login?next=${encodeURIComponent("/areas")}`);
  await expect(page).toHaveURL(/localhost:\d+\/areas$/);
  for (const bad of ["//evil.com", "/\\evil.com","https://evil.com/", "/x%0d%0aSet-Cookie:a=b"]) {
    await context.clearCookies();
    await mpinSignIn(page, "Email", AGENT_EMAIL, PIN_1, bad);
    await expect(page).toHaveURL(/localhost:\d+\/admin$/, { timeout: 30_000 });
  }
});
