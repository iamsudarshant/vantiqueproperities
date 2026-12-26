/**
 * Input validation for RERA ID lists (Phase 0 step 1). Pure; used by the planner and the CLI.
 *
 * The spec's regex `^P5\d{10}$` is NOT used: the registry also holds the newer 15-character IDs
 * (PR/PM/PC/PP + 13 digits), so we use the app's own RERA_ID_PATTERN (src/lib/format.ts).
 */
import { RERA_ID_PATTERN } from "../format";

export type RejectReason = "invalid_format" | "duplicate" | "not_in_registry";
export type InputReject = { line: number; input: string; reason: RejectReason };

/** Trim, strip quotes, uppercase. */
export function cleanReraId(raw: string): string {
  return raw.trim().replace(/^["']|["']$/g, "").trim().toUpperCase();
}

/** Validate and dedupe. Blank lines and `#` comments are ignored; `line` is 1-based. */
export function validateReraIds(lines: readonly string[]): { valid: string[]; rejects: InputReject[] } {
  const valid: string[] = [];
  const seen = new Set<string>();
  const rejects: InputReject[] = [];
  lines.forEach((raw, i) => {
    const id = cleanReraId(raw);
    if (!id || id.startsWith("#")) return;
    if (!RERA_ID_PATTERN.test(id)) rejects.push({ line: i + 1, input: raw.trim(), reason: "invalid_format" });
    else if (seen.has(id)) rejects.push({ line: i + 1, input: raw.trim(), reason: "duplicate" });
    else {
      seen.add(id);
      valid.push(id);
    }
  });
  return { valid, rejects };
}

/** Split a pasted list / file body: newlines, commas, semicolons, whitespace; first CSV column if a header says rera. */
export function splitReraInput(text: string): string[] {
  const lines = text.split(/\r?\n/);
  if (lines.length && /rera/i.test(lines[0]) && lines[0].includes(",")) {
    const col = lines[0].split(",").findIndex((h) => /rera/i.test(h));
    return lines.slice(1).map((l) => l.split(",")[col] ?? "");
  }
  return text.split(/[\s,;]+/);
}
