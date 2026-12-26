import { MAHARERA_ASSESSMENT_SHORT } from "./source-label";

/** Admin label for an evidence record (owner decision 2026-11-18: file names and paths are never displayed). */
export function recordLabel(id: number, reraId: string | null | undefined, projectName: string | null | undefined): string {
  return `MahaRERA assessment record #${id} — ${[reraId ?? "registration not identified", projectName].filter(Boolean).join(" ")}`;
}

/**
 * Defensive scrub for any stored text shown in the UI: evidence file names ("…public_project_view_….png"), file ids
 * with tile numbers and old screenshot wording are replaced by the MahaRERA assessment label (owner decision 2026-11-18).
 */
export function scrub(v: string | null | undefined): string | null {
  if (v == null) return null;
  return String(v)
    .replace(/project_file\s*#\d+\s*\S*?\.(png|jpe?g|webp|pdf)(\s*tile\s*\d+)?/gi, MAHARERA_ASSESSMENT_SHORT)
    .replace(/\S*public_project_view_[^\s)]*(\s*\(\d+\))?(\.(png|jpe?g|webp|pdf))?/gi, MAHARERA_ASSESSMENT_SHORT)
    .replace(/MahaRERA page \(owner screenshot\)|owner[- ]supplied (MahaRERA )?(page )?screenshots?|owner screenshots?/gi, MAHARERA_ASSESSMENT_SHORT)
    .replace(/,?\s*tiles?\s+\d+(\s*,\s*\d+)*/gi, "")
    .replace(/\)\)\.png/gi, ")");
}
