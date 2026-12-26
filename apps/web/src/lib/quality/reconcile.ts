/**
 * Phase 6 step 2: resolve open conflict_log rows with the MahaRERA-wins rule (spec global rule 2).
 * Only rows with resolution IS NULL are touched; decisions already taken by people or capture agents are kept.
 */
import type { QueryFn } from "./load";

export type Resolution = "maharera_wins" | "manual";

/** True for MahaRERA itself, the AskRera CSV (derived from MahaRERA filings) and MahaRERA documents. */
export function isMahaRera(source: string | null | undefined): boolean {
  return !!source && /maha\s*-?\s*rera|maharerait|askrera|askrera_maharera/i.test(source);
}

/** The official portal ranks above the AskRera snapshot. */
function reraRank(source: string): number {
  if (/askrera/i.test(source)) return 1;
  return 2;
}

/**
 * Decision for one conflict: MahaRERA vs a non-MahaRERA source → maharera_wins. Two MahaRERA-family sources of
 * different rank (portal vs AskRera snapshot) → maharera_wins (the portal value is the regulated one). Anything else
 * (two portals, two MahaRERA sources of equal rank, unknown sources) → manual.
 */
export function decideResolution(sourceA: string, sourceB: string): Resolution {
  const a = isMahaRera(sourceA);
  const b = isMahaRera(sourceB);
  if (a !== b) return "maharera_wins";
  if (a && b && reraRank(sourceA) !== reraRank(sourceB)) return "maharera_wins";
  return "manual";
}

/** Applies decideResolution to every open conflict. Returns counts. */
export async function reconcileConflicts(q: QueryFn, opts: { dryRun?: boolean } = {}): Promise<{ open: number; mahareraWins: number; manual: number }> {
  const rows = await q<{ id: number; source_a: string; source_b: string }>("SELECT id, source_a, source_b FROM conflict_log WHERE resolution IS NULL ORDER BY id LIMIT 50000");
  const wins: number[] = [];
  const manual: number[] = [];
  for (const r of rows) (decideResolution(r.source_a, r.source_b) === "maharera_wins" ? wins : manual).push(Number(r.id));
  if (!opts.dryRun) {
    for (let i = 0; i < wins.length; i += 1000) {
      const part = wins.slice(i, i + 1000);
      await q(`UPDATE conflict_log SET resolution = 'maharera_wins', resolved_at = UTC_TIMESTAMP() WHERE resolution IS NULL AND id IN (${part.map(() => "?").join(",")})`, part);
    }
    for (let i = 0; i < manual.length; i += 1000) {
      const part = manual.slice(i, i + 1000);
      await q(`UPDATE conflict_log SET resolution = 'manual' WHERE resolution IS NULL AND id IN (${part.map(() => "?").join(",")})`, part);
    }
  }
  return { open: rows.length, mahareraWins: wins.length, manual: manual.length };
}
