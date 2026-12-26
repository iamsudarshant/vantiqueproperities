/// <reference types="node" />
import { defineConfig } from "vite";

/**
 * Build expiry: the app refuses to open its data this many days after the build.
 * Change the default here, or set it per build: `EXPIRY_DAYS=90 npm run apk` (PowerShell: `$env:EXPIRY_DAYS=90; npm run apk`).
 * 0 disables expiry (not recommended for copies given to the team).
 */
const DEFAULT_EXPIRY_DAYS = 120;
const expiryDays = process.env.EXPIRY_DAYS != null && process.env.EXPIRY_DAYS !== "" ? Number(process.env.EXPIRY_DAYS) : DEFAULT_EXPIRY_DAYS;
if (!Number.isFinite(expiryDays) || expiryDays < 0) throw new Error(`EXPIRY_DAYS must be a number of days >= 0, got "${process.env.EXPIRY_DAYS}"`);

// Relative asset paths: the bundle is served from the app package (Capacitor: https://localhost on Android,
// capacitor://localhost on iOS) with no network.
export default defineConfig({
  base: "./",
  build: { outDir: "dist", assetsInlineLimit: 0, chunkSizeWarningLimit: 2000, target: "es2020" },
  define: {
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    __EXPIRY_DAYS__: JSON.stringify(expiryDays),
  },
});
