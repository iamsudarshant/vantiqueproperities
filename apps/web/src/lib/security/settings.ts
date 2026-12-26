/**
 * Security thresholds (table security_settings, k/v). Defaults mirror the INSERT IGNORE rows in
 * db/migrations/033_security.sql and 036_security_blocks.sql (auto-blocking ON, 30-minute blocks), so the app
 * behaves the same before the migration, with an empty table, or when the database is unreachable (fail-open to
 * defaults). The 033 keys block_base_minutes / block_max_minutes (escalating blocks) are kept in the table but no
 * longer read: since 2026-11-24 every automatic block has the same length (auto_block_minutes).
 *
 * Read path: `securitySettings()` is synchronous and cached for 60 s; a stale cache triggers a background reload.
 * The proxy therefore never waits on MySQL for settings.
 */

export type SettingSpec = { key: string; label: string; help: string; min: number; max: number; def: number; hidden?: boolean };

export const SETTING_SPECS = [
  { key: "auto_block_enabled", label: "Auto-blocking", help: "1 = block automatically (owner default since 2026-11-24); 0 = log-only (records 'would block' events).", min: 0, max: 1, def: 1 },
  { key: "auto_block_minutes", label: "Auto-block length (minutes)", help: "Each automatic block lasts this long, then access returns by itself. A repeat offence after that starts a new block of the same length.", min: 1, max: 1440, def: 30 },
  { key: "page_per_min", label: "Page views per IP per minute", help: "Visitors who are not signed in. Prefetches count 0.2. Signed-in visitors (validated session) are not limited here.", min: 20, max: 5000, def: 120 },
  { key: "page_burst_10s", label: "Page burst per 10 seconds", help: "Short-window ceiling against bursts (not signed in).", min: 5, max: 1000, def: 40 },
  { key: "api_per_min", label: "API calls per IP per minute", help: "All /api/* routes together, not signed in; routes add tighter limits of their own for everyone.", min: 30, max: 10000, def: 300 },
  { key: "post_per_min", label: "Form posts per IP per minute", help: "Server actions and form submissions, not signed in (sign-in itself has its own limits).", min: 10, max: 2000, def: 60 },
  { key: "crawler_per_min", label: "Verified crawler requests per minute", help: "Googlebot / Bingbot verified by reverse + forward DNS.", min: 60, max: 20000, def: 600 },
  { key: "risk_block_score", label: "Risk score that blocks", help: "0–100+. Auto-block (or log 'would block') at or above this.", min: 40, max: 200, def: 80 },
  { key: "strikes_to_block", label: "Rate-limit strikes for full weight", help: "429 episodes within 10 minutes before the rate-limit signal reaches its maximum.", min: 2, max: 50, def: 5 },
  { key: "events_retention_days", label: "Security event retention (days)", help: "Used by scripts/security-cleanup.ts (dry-run unless --apply).", min: 7, max: 3650, def: 90 },
  {
    key: "auto_block_loopback",
    label: "Test only: allow blocking loopback",
    help: "Lets 127.0.0.1/::1 be auto-blocked. Honoured only outside production or on the E2E server (E2E_SERVER_MODE). Never shown in the admin form.",
    min: 0,
    max: 1,
    def: 0,
    hidden: true,
  },
] as const satisfies readonly SettingSpec[];

export type SettingKey = (typeof SETTING_SPECS)[number]["key"];

export type SecuritySettings = {
  autoBlockEnabled: boolean;
  pagePerMin: number;
  pageBurst10s: number;
  apiPerMin: number;
  postPerMin: number;
  crawlerPerMin: number;
  riskBlockScore: number;
  strikesToBlock: number;
  /** Length of every automatic block (a repeat offence after expiry gets a new block of the same length). */
  autoBlockMinutes: number;
  /** Test-only switch (see loopbackBlockingAllowed in enforce.ts). */
  autoBlockLoopback: boolean;
  eventsRetentionDays: number;
};

/** Validates one raw value; null when it is not an integer within the spec's range. */
export function validateSetting(key: string, raw: unknown): number | null {
  const spec = SETTING_SPECS.find((s) => s.key === key);
  if (!spec) return null;
  const s = String(raw ?? "").trim();
  if (!/^\d{1,6}$/.test(s)) return null;
  const n = Number(s);
  return n >= spec.min && n <= spec.max ? n : null;
}

/** Builds settings from k/v rows; unknown keys are ignored, invalid values fall back to the default. */
export function parseSettings(rows: { k: string; v: string }[]): SecuritySettings {
  const m = new Map<string, number>();
  for (const s of SETTING_SPECS) m.set(s.key, s.def);
  for (const r of rows) {
    const n = validateSetting(r.k, r.v);
    if (n != null) m.set(r.k, n);
  }
  const g = (k: SettingKey) => m.get(k)!;
  return {
    autoBlockEnabled: g("auto_block_enabled") === 1,
    pagePerMin: g("page_per_min"),
    pageBurst10s: g("page_burst_10s"),
    apiPerMin: g("api_per_min"),
    postPerMin: g("post_per_min"),
    crawlerPerMin: g("crawler_per_min"),
    riskBlockScore: g("risk_block_score"),
    strikesToBlock: g("strikes_to_block"),
    autoBlockMinutes: g("auto_block_minutes"),
    autoBlockLoopback: g("auto_block_loopback") === 1,
    eventsRetentionDays: g("events_retention_days"),
  };
}

export const DEFAULT_SETTINGS: SecuritySettings = parseSettings([]);

type SettingsCache = { value: SecuritySettings; loadedAt: number; loading: Promise<void> | null };

declare global {
  var __vpSecuritySettings: SettingsCache | undefined;
}

const TTL_MS = 60_000;

function cache(): SettingsCache {
  globalThis.__vpSecuritySettings ??= { value: DEFAULT_SETTINGS, loadedAt: 0, loading: null };
  return globalThis.__vpSecuritySettings;
}

/** Loads settings from the database into the cache. Fails open (keeps the previous value). */
export async function loadSecuritySettings(): Promise<SecuritySettings> {
  const c = cache();
  if (!c.loading) {
    c.loading = (async () => {
      try {
        const { query } = await import("../db");
        const rows = await query<{ k: string; v: string }>("SELECT k, v FROM security_settings");
        c.value = parseSettings(rows);
      } catch {
        // table missing or DB down: keep the previous value (defaults on first load)
      } finally {
        c.loadedAt = Date.now();
        c.loading = null;
      }
    })();
  }
  await c.loading;
  return c.value;
}

/** Cached settings (synchronous). Starts a background reload when older than 60 s. */
export function securitySettings(): SecuritySettings {
  const c = cache();
  if (Date.now() - c.loadedAt > TTL_MS && !c.loading) void loadSecuritySettings();
  return c.value;
}

/** Forces the next read to reload (after an admin change). */
export function invalidateSecuritySettings(): void {
  cache().loadedAt = 0;
}
