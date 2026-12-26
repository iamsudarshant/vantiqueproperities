import { defineConfig, devices } from "@playwright/test";
import os from "node:os";
import path from "node:path";

// Kept outside the project tree: a log file inside it is watched by `next dev` and causes reload loops.
export const DEV_LOG = path.join(os.tmpdir(), "vpapp-e2e-dev-server.log");

/** Disposable database for E2E (recreated by global-setup). Override with E2E_DATABASE_URL. */
export const E2E_DATABASE_URL = process.env.E2E_DATABASE_URL ?? "postgres://vpapp:vpapp_local@127.0.0.1:5433/vpapp_e2e_test";
/** Sample screenshot folder for the source-file viewer test (the real VPapp/projects folder is not required). */
export const E2E_DD_PROJECTS_DIR = path.join(__dirname, "e2e", "fixtures", "dd-projects");
export const E2E_ADMIN_EMAIL = "e2e-admin@example.test";
/**
 * Made-up MPIN for E2E test users (never a real account's PIN). Specs sign in by MPIN so they don't consume the
 * production per-email OTP cap (5 codes/hour); the email-code flow has one dedicated test in phase1.spec.ts.
 */
export const E2E_TEST_MPIN = "470315";
/** Made-up HEALTH_TOKEN for the E2E server only (lets specs read the detailed /api/health checks). */
export const E2E_HEALTH_TOKEN = "e2e-health-token-not-a-secret-0001";

/**
 * E2E against `next dev` on port 3100. SMTP is left unconfigured, so login codes are written
 * to the dev-server console, which the tests read from DEV_LOG.
 */
export default defineConfig({
  testDir: "./e2e",
  // Seeds the E2E admin's MPIN. Runs after webServer is up (the DB is reset + migrated by the webServer command).
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  retries: process.env.CI ? 1 : 0,
  use: { baseURL: "http://localhost:3100", trace: "retain-on-failure" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] }, testIgnore: /admin|flows/ },
  ],
  webServer: {
    // Reset the disposable DB, build, then run the production server (closest to deployment; also works while a
    // developer's own `next dev` is running, which Next allows only once per folder).
    command: `node scripts/e2e-reset-db.mjs && node node_modules/next/dist/bin/next build && node scripts/dev-with-log.mjs`,
    url: "http://localhost:3100/api/health",
    reuseExistingServer: false,
    timeout: 600_000,
    env: {
      DATABASE_URL: E2E_DATABASE_URL,
      ADMIN_EMAILS: E2E_ADMIN_EMAIL,
      RATE_LIMIT_MULTIPLIER: "50",
      HEALTH_TOKEN: E2E_HEALTH_TOKEN,
      E2E_SERVER_MODE: "start",
      DD_PROJECTS_DIR: E2E_DD_PROJECTS_DIR,
      MAIL_TRANSPORT: "console",
      NEXT_PUBLIC_SITE_URL: "http://localhost:3100",
      ANTHROPIC_API_KEY: "",
      SMTP_HOST: "", SMTP_USER: "", SMTP_PASS: "", EMAIL_FROM: "",
    },
  },
});
