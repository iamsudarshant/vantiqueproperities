/**
 * Cookie consent (2026-12-27), shared by browser and server. The choice is kept in the first-party cookie
 * `vp_consent` (not httpOnly, so the page can read it; 180 days): "v1.a<0|1>.p<0|1>".
 *   necessary    always on: sign-in session, this consent cookie, compare list and saved searches (features the
 *                visitor asks for), security limits
 *   preferences  theme, map style, collapsed sections, cached map pins (lib/pin-cache)
 *   analytics    vp_vid: a random visitor id to count unique project-page views (api/track/project-view)
 * No choice yet = optional categories off.
 */
export const CONSENT_COOKIE = "vp_consent";
export const CONSENT_MAX_AGE_S = 180 * 24 * 3600;
export type Consent = { analytics: boolean; preferences: boolean };
export const NO_CONSENT: Consent = { analytics: false, preferences: false };

export function parseConsent(value: string | null | undefined): Consent | null {
  const m = /^v1\.a([01])\.p([01])$/.exec(value ?? "");
  return m ? { analytics: m[1] === "1", preferences: m[2] === "1" } : null;
}

export function serializeConsent(c: Consent): string {
  return `v1.a${c.analytics ? 1 : 0}.p${c.preferences ? 1 : 0}`;
}
