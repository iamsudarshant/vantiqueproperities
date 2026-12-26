import "server-only";
import { cache } from "react";
import { pool, query } from "../db";
import { env, isSmtpConfigured } from "../env";
import { goLiveChecklist, SETTING_KEYS, validateSettings, type SettingKey, type SiteSettings } from "./settings-schema";

/**
 * Site settings store (table site_settings, migration 029). Reads never throw: when the database is unavailable the
 * pages render without company details (blank values are never shown publicly).
 */
export const getSiteSettings = cache(async (): Promise<SiteSettings> => {
  try {
    const rows = await query<{ setting_key: string; value: string | null }>("SELECT setting_key, value FROM site_settings");
    const known = new Set<string>(SETTING_KEYS);
    const out: SiteSettings = {};
    for (const r of rows) if (known.has(r.setting_key) && r.value?.trim()) out[r.setting_key as SettingKey] = r.value.trim();
    return out;
  } catch {
    return {};
  }
});

export type SaveResult = { ok: true; changed: SettingKey[] } | { ok: false; errors: Partial<Record<SettingKey, string>> };

/** Validates and saves every setting in one transaction; writes one audit_log row listing the changed keys (old → new). */
export async function saveSiteSettings(input: Record<string, unknown>, actorId: number): Promise<SaveResult> {
  const v = validateSettings(input);
  if (!v.ok) return v;
  const conn = await pool().getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query("SELECT setting_key, value FROM site_settings FOR UPDATE");
    const current = new Map((rows as { setting_key: string; value: string | null }[]).map((r) => [r.setting_key, r.value ?? ""]));
    const changed: SettingKey[] = [];
    const diff: Record<string, { from: string | null; to: string | null }> = {};
    for (const key of SETTING_KEYS) {
      const next = v.values[key];
      const prev = current.get(key) ?? "";
      if (next === prev) continue;
      changed.push(key);
      diff[key] = { from: prev || null, to: next || null };
      if (next) {
        await conn.query(
          "INSERT INTO site_settings (setting_key, value, updated_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value), updated_by = VALUES(updated_by)",
          [key, next, actorId],
        );
      } else {
        await conn.query("DELETE FROM site_settings WHERE setting_key = ?", [key]);
      }
    }
    if (changed.length) {
      await conn.query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, 'site_settings.update', 'site_settings', 'site', ?)", [
        actorId, JSON.stringify(diff),
      ]);
    }
    await conn.commit();
    return { ok: true, changed };
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
}

/** Go-live checklist with environment checks (booleans only; no secrets leave this function). */
export async function getGoLiveChecklist() {
  const s = await getSiteSettings();
  const e = env();
  let publicUrl = false;
  try {
    const u = new URL(e.NEXT_PUBLIC_SITE_URL);
    publicUrl = u.protocol === "https:" && !/^(localhost|127\.|10\.|192\.168\.)/.test(u.hostname);
  } catch {
    publicUrl = false;
  }
  return goLiveChecklist(s, { smtpConfigured: isSmtpConfigured(e), siteUrlIsPublic: publicUrl });
}
