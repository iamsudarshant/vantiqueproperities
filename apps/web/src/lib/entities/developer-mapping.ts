/**
 * Developer mapping (Admin → Developer mapping): which promoters (legal entities) may belong to a developer (brand).
 * Pure scoring of match signals; the DB layer (developer-mapping-db.ts) gathers them. Suggestions are only ever
 * shown to editors: nothing here links anything.
 *
 * Signals (real registry / site data only), strongest first:
 *   website   — the promoter is attached to the same official developer website (developer_site_entities).
 *   director  — the promoter shares a director DIN with a member (promoter_directors).
 *   address   — same registered office address as a member (normalised).
 *   person    — a person named in MahaRERA promoter filings (rera_promoter_persons) has the same name as one filed for a
 *               member. Names are not unique, so this is weaker and shown as "same name, not verified by DIN".
 *   project   — the promoter's projects are registered under the brand's name ("Godrej Reserve" for an SPV).
 *   name      — the promoter's name starts with the same distinctive word as the brand.
 */

export type SignalKind = "website" | "director" | "address" | "person" | "project" | "name";
export type Signal = { kind: SignalKind; detail: string };

export const SIGNAL_WEIGHT: Record<SignalKind, number> = { website: 0.9, director: 0.9, address: 0.6, person: 0.45, project: 0.5, name: 0.4 };
export const SIGNAL_LABEL: Record<SignalKind, string> = {
  website: "Same official website",
  director: "Shared director (DIN)",
  address: "Same registered address",
  person: "Same person name in RERA filings",
  project: "Projects named after the developer",
  name: "Name starts with the developer's name",
};

export type Candidate = {
  developerId: number;
  legalName: string;
  projects: number;
  /** Brand the promoter is currently in (another developer), if any. */
  currentBrand: string | null;
  signals: Signal[];
  score: number;
};

/**
 * Combined score in 0..1 (noisy-OR of the distinct signal kinds): two independent weak signals rank above one.
 * The same kind counted twice does not add up.
 */
export function scoreSignals(signals: Signal[]): number {
  const kinds = [...new Set(signals.map((s) => s.kind))];
  const miss = kinds.reduce((p, k) => p * (1 - SIGNAL_WEIGHT[k]), 1);
  return Math.round((1 - miss) * 100) / 100;
}

/** Merge per-signal hits into ranked candidates (score desc, then projects desc, then name). */
export function rankCandidates(
  hits: Array<{ developerId: number; legalName: string; projects: number; currentBrand: string | null; signal: Signal }>,
  exclude: Set<number>,
  limit = 50,
): Candidate[] {
  const by = new Map<number, Candidate>();
  for (const h of hits) {
    if (exclude.has(h.developerId)) continue;
    let c = by.get(h.developerId);
    if (!c) {
      c = { developerId: h.developerId, legalName: h.legalName, projects: h.projects, currentBrand: h.currentBrand, signals: [], score: 0 };
      by.set(h.developerId, c);
    }
    if (!c.signals.some((s) => s.kind === h.signal.kind && s.detail === h.signal.detail)) c.signals.push(h.signal);
  }
  const out = [...by.values()];
  for (const c of out) {
    c.signals.sort((a, b) => SIGNAL_WEIGHT[b.kind] - SIGNAL_WEIGHT[a.kind]);
    c.score = scoreSignals(c.signals);
  }
  return out.sort((a, b) => b.score - a.score || b.projects - a.projects || a.legalName.localeCompare(b.legalName)).slice(0, limit);
}

/** "Mr. Rajesh  K. Shah" → "RAJESH K SHAH" (titles and punctuation dropped) for same-name matching. */
export function normalisePersonName(name: string): string {
  return name
    .toUpperCase()
    .replace(/[^A-Z ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !["MR", "MRS", "MS", "MISS", "DR", "SHRI", "SMT", "SHRIMATI", "KUM", "LATE"].includes(w))
    .join(" ");
}

/** Host of a website URL without "www." (null when unparsable). */
export function siteHost(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase().replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

/** One-line evidence text for a link made from a suggestion. */
export function evidenceFromSignals(signals: Signal[]): string {
  return signals.map((s) => `${SIGNAL_LABEL[s.kind]}: ${s.detail}`).join("; ").slice(0, 900);
}
