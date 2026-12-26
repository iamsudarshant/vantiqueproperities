/**
 * Consolidation rules (pure, unit-tested): docs/DUE_DILIGENCE_SPEC.md §3 stages 4–5.
 *  - The registration number is the only join key; captures without one are never joined to anything.
 *  - Complementary captures: per top-level section, the capture where the section is legible wins; a value that is
 *    unreadable / blank in one capture and legible in another is NOT a conflict (provenance → the legible file + tile).
 *  - Only differing legible values are conflicts; both values are kept, nothing is auto-resolved.
 *  - Coordinates shared by more than one registration are suspect and never applied automatically.
 */
import { flattenPayload, sectionHasUnreadable, toCapture, unreadableList, unreadableMatcher, type Capture, type Payload } from "./extract";
import { checkCoords } from "./normalize";

export type CaptureInput = { fileId: number; file: string; sha256: string; extractionId: number; engine: string; payload: Payload };

export type FieldConflict = {
  registrationNo: string; field: string;
  values: { fileId: number; file: string; tile: string | null; original: string | null; normalized: string }[];
};

export type MissingField = { field: string; state: "unreadable" | "not_on_page" | "blank" };

export type Consolidated = {
  registrationNo: string;
  captures: CaptureInput[];
  /** Merged payload (legible sections chosen per capture) and the source capture of each top-level section. */
  payload: Payload;
  sectionSource: Record<string, { fileId: number; file: string; tile: number | null }>;
  capture: Capture;
  conflicts: FieldConflict[];
  missing: MissingField[];
  /** Capture-level data-quality flags (parking totals, litigation Yes/NO LITIGATION, promoter change, spelling …). */
  flags: (Capture["flags"][number] & { fileId: number; file: string })[];
  sharedCoordinate: boolean;
};

/** Fields every MahaRERA page capture should yield. revisedCompletion is optional (absent/blank = not applicable). */
export const REQUIRED_FIELDS = [
  "basic.registrationNumber", "basic.projectName", "basic.projectStatus", "basic.registrationDate", "basic.originalCompletion",
  "land.ctsSurveyNo", "land.projectLandAreaSqm", "address.pincode", "address.district", "address.taluka", "address.village",
  "address.latitude", "address.longitude", "promoter.name", "promoter.type", "litigation.answer", "financialEncumbrance.answer",
  "buildings.rows", "units.rows", "parking.buildings",
] as const;

const META = new Set(["image", "unreadable", "otherObservations", "file", "viewId", "_notPresent"]);
/** Diff marker for a value the verifier confirmed is not shown on the page. */
export const NOT_PRESENT = "(not present on page)";

function blank(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);
}

/** Section-level legibility score (higher is better): penalise unreadable entries and null-only content. */
function sectionScore(p: Payload, key: string): number {
  const v = p[key];
  if (v === undefined) return -3;
  if (v === "collapsed") return -2;
  const unread = unreadableList(p);
  let score = 0;
  if (sectionHasUnreadable(unread, key)) score -= 2 * unread.filter((u) => u.field === key || u.field.startsWith(`${key}.`) || u.field.startsWith(`${key}[`)).length;
  const leaves = flattenPayload({ [key]: v } as Payload).filter((r) => r.section === key);
  score += leaves.filter((r) => r.normalized != null).length * 0.01;
  return score;
}

export function missingFields(p: Payload): MissingField[] {
  const match = unreadableMatcher(unreadableList(p));
  const out: MissingField[] = [];
  for (const f of REQUIRED_FIELDS) {
    const [sec, ...rest] = f.split(".");
    const s = p[sec] as Record<string, unknown> | undefined;
    const u = match(f) ?? (unreadableList(p).some((x) => x.field.startsWith(`${f}[`)) ? { field: f } : null);
    if (s === undefined || s === null || (typeof s === "object" && !(rest[0] in s))) {
      out.push({ field: f, state: u ? "unreadable" : "not_on_page" });
      continue;
    }
    const v = (s as Record<string, unknown>)[rest[0]];
    if (u && blank(v)) out.push({ field: f, state: "unreadable" });
    else if (blank(v)) {
      // Lat/long "0.000…" is a value on the page but means "coordinates missing".
      out.push({ field: f, state: "blank" });
    } else if ((f === "address.latitude" || f === "address.longitude") && !checkCoords(p.address && (p.address as Record<string, unknown>).latitude, p.address && (p.address as Record<string, unknown>).longitude).ok) {
      out.push({ field: f, state: "blank" });
    }
  }
  return out;
}

/** Group captures by registration number (exact duplicates by sha256 collapse into one capture). */
export function groupByRegistration(caps: CaptureInput[]): { groups: Map<string, CaptureInput[]>; noRegistration: CaptureInput[] } {
  const groups = new Map<string, CaptureInput[]>();
  const noRegistration: CaptureInput[] = [];
  const seenSha = new Set<string>();
  for (const c of caps) {
    if (seenSha.has(c.sha256)) continue;
    seenSha.add(c.sha256);
    const reg = toCapture(c.payload).registrationNo;
    if (!reg) {
      noRegistration.push(c);
      continue;
    }
    if (!groups.has(reg)) groups.set(reg, []);
    groups.get(reg)!.push(c);
  }
  for (const list of groups.values()) list.sort((a, b) => a.file.localeCompare(b.file));
  return { groups, noRegistration };
}

export function consolidateGroup(registrationNo: string, captures: CaptureInput[]): Omit<Consolidated, "sharedCoordinate"> {
  if (!captures.length) throw new Error("No captures.");
  const sections = new Set<string>();
  for (const c of captures) for (const k of Object.keys(c.payload)) if (!META.has(k)) sections.add(k);

  // Base = capture with the fewest unreadable entries.
  const base = captures.slice().sort((a, b) => unreadableList(a.payload).length - unreadableList(b.payload).length)[0];
  const merged: Payload = JSON.parse(JSON.stringify(base.payload));
  const sectionSource: Consolidated["sectionSource"] = {};
  let unread = unreadableList(base.payload);
  for (const sec of sections) {
    let best = base;
    let bestScore = sectionScore(base.payload, sec);
    for (const c of captures) {
      const s = sectionScore(c.payload, sec);
      if (s > bestScore + 1e-9) {
        best = c;
        bestScore = s;
      }
    }
    if (best !== base) {
      merged[sec] = JSON.parse(JSON.stringify(best.payload[sec]));
      unread = unread.filter((u) => !(u.field === sec || u.field.startsWith(`${sec}.`) || u.field.startsWith(`${sec}[`)));
      unread.push(...unreadableList(best.payload).filter((u) => u.field === sec || u.field.startsWith(`${sec}.`) || u.field.startsWith(`${sec}[`)));
    }
    const v = best.payload[sec];
    const tile = v && typeof v === "object" && !Array.isArray(v) && (v as Record<string, unknown>)._tile != null ? Number((v as Record<string, unknown>)._tile) : null;
    sectionSource[sec] = { fileId: best.fileId, file: best.file, tile };
  }
  merged.unreadable = unread;
  merged.otherObservations = captures.flatMap((c) => (Array.isArray(c.payload.otherObservations) ? c.payload.otherObservations : []));

  // Field-level diff of legible values across captures.
  const conflicts: FieldConflict[] = [];
  if (captures.length > 1) {
    const byPath = new Map<string, FieldConflict["values"]>();
    for (const c of captures) {
      for (const r of flattenPayload(c.payload)) {
        if (META.has(r.section) || r.sensitive || r.normalized == null) continue;
        if (r.status === "manual_review" && /^unreadable/.test(r.note ?? "")) continue;
        if (!byPath.has(r.fieldPath)) byPath.set(r.fieldPath, []);
        byPath.get(r.fieldPath)!.push({ fileId: c.fileId, file: c.file, tile: r.tile, original: r.original, normalized: r.normalized });
      }
      for (const fp of (Array.isArray(c.payload._notPresent) ? c.payload._notPresent : []) as string[]) {
        if (!byPath.has(fp)) byPath.set(fp, []);
        byPath.get(fp)!.push({ fileId: c.fileId, file: c.file, tile: null, original: null, normalized: NOT_PRESENT });
      }
    }
    for (const [field, values] of byPath) {
      if (new Set(values.map((v) => v.normalized.toUpperCase())).size > 1) conflicts.push({ registrationNo, field, values });
    }
  }

  const flags: Consolidated["flags"] = [];
  for (const c of captures) for (const f of toCapture(c.payload).flags) flags.push({ ...f, fileId: c.fileId, file: c.file });
  const capture = toCapture(merged);
  return { registrationNo, captures, payload: merged, sectionSource, capture, conflicts, missing: missingFields(merged), flags };
}

/** Coordinate keys (6 dp) used by more than one registration. */
export function sharedCoordinates(groups: { registrationNo: string; capture: Capture }[]): Map<string, string[]> {
  const byKey = new Map<string, Set<string>>();
  for (const g of groups) {
    const c = g.capture.address.coords;
    if (!c.ok) continue;
    const key = `${c.lat.toFixed(6)},${c.lng.toFixed(6)}`;
    if (!byKey.has(key)) byKey.set(key, new Set());
    byKey.get(key)!.add(g.registrationNo);
  }
  return new Map([...byKey].filter(([, s]) => s.size > 1).map(([k, s]) => [k, [...s].sort()]));
}

export function consolidateAll(caps: CaptureInput[]): { projects: Consolidated[]; noRegistration: CaptureInput[]; shared: Map<string, string[]> } {
  const { groups, noRegistration } = groupByRegistration(caps);
  const partial = [...groups].map(([reg, list]) => consolidateGroup(reg, list));
  const shared = sharedCoordinates(partial);
  const sharedRegs = new Set([...shared.values()].flat());
  const projects = partial.map((p) => ({ ...p, sharedCoordinate: sharedRegs.has(p.registrationNo) }));
  return { projects, noRegistration, shared };
}
