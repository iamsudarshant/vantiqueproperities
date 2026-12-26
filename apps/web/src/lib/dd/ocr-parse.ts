/**
 * MahaRERA project-page OCR parser (pure, unit-tested). Maps OCR words (with bounding boxes, page coordinates) into
 * the SCHEMA.md shape by label/value proximity: the page prints each label with its value directly below it, often
 * two to four label columns per row, so a value is the words on the next line(s) whose horizontal centre falls under
 * the label's column. Anything not found confidently stays null and is listed in `unreadable` (→ manual_review).
 * Never guesses: a value that fails its type check (number, date, Yes/No, pincode, coordinate) is dropped.
 */
import { findRegistrationNo, parseDate, parseNumber, parseYesNo } from "./normalize";

export type OcrWord = { text: string; x0: number; y0: number; x1: number; y1: number; conf: number };
export type OcrLine = { words: OcrWord[]; y0: number; y1: number; text: string };

/** Group words into lines (sorted by y, then x). Words whose vertical centres are within `tol` px share a line. */
export function toLines(input: OcrWord[], tol = 10): OcrLine[] {
  // Drop near-identical duplicates (same text at the same spot, read twice around a tile overlap); keep the best.
  const words: OcrWord[] = [];
  for (const w of input.slice().sort((a, b) => b.conf - a.conf)) {
    if (!words.some((x) => x.text === w.text && Math.abs(x.x0 - w.x0) < 4 && Math.abs(x.y0 - w.y0) < 8)) words.push(w);
  }
  const sorted = words.filter((w) => w.text.trim()).slice().sort((a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2 || a.x0 - b.x0);
  const lines: OcrLine[] = [];
  for (const w of sorted) {
    const cy = (w.y0 + w.y1) / 2;
    const l = lines.find((x) => Math.abs((x.y0 + x.y1) / 2 - cy) <= tol);
    if (l) {
      l.words.push(w);
      l.y0 = Math.min(l.y0, w.y0);
      l.y1 = Math.max(l.y1, w.y1);
    } else lines.push({ words: [w], y0: w.y0, y1: w.y1, text: "" });
  }
  for (const l of lines) {
    l.words.sort((a, b) => a.x0 - b.x0);
    l.text = l.words.map((w) => w.text).join(" ");
  }
  return lines.sort((a, b) => a.y0 - b.y0);
}

type Hit = { line: number; x0: number; x1: number; y1: number; right: number };

/** Label regex tolerant of OCR junk: up to two 1–2 character tokens may sit between the label words. */
export function lab(words: string, flags = "i"): RegExp {
  const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  return new RegExp(words.split(/\s+/).map(esc).join("\\s+(?:\\S{1,2}\\s+){0,2}"), flags);
}

/** Find a label (regex over the line text) and return the x-span of the matched words. */
export function findLabel(lines: OcrLine[], re: RegExp, after = 0): Hit | null {
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.y0 < after) continue;
    let pos = 0;
    const spans = l.words.map((w) => {
      const s = { start: pos, end: pos + w.text.length, w };
      pos += w.text.length + 1;
      return s;
    });
    const m = re.exec(l.text);
    if (!m) continue;
    const a = m.index, b = m.index + m[0].length;
    const ws = spans.filter((s) => s.end > a && s.start < b).map((s) => s.w);
    if (!ws.length) continue;
    const x1 = Math.max(...ws.map((w) => w.x1));
    // Column right edge: the next word on the label line that starts after a wide gap (another label column).
    let right = Infinity, prev = x1;
    for (const w of l.words.filter((x) => x.x0 > x1)) {
      if (w.x0 - prev > 25) {
        right = w.x0 - 5;
        break;
      }
      prev = w.x1;
    }
    return { line: i, x0: Math.min(...ws.map((w) => w.x0)), x1, y1: Math.max(...ws.map((w) => w.y1)), right };
  }
  return null;
}

/**
 * Words under a label: the first line(s) below the label (within `maxGap` px) that have words whose centre lies in
 * the label's column [x0 - pad, x1 + pad]. Stops at the next line that has nothing in the column.
 */
export function valueBelow(lines: OcrLine[], hit: Hit, opts: { pad?: number; maxGap?: number; maxLines?: number; stop?: RegExp } = {}): { text: string; conf: number } | null {
  const pad = opts.pad ?? 40, maxGap = opts.maxGap ?? 70, maxLines = opts.maxLines ?? 1;
  const out: OcrWord[] = [];
  let lastY = hit.y1;
  let taken = 0;
  for (let i = hit.line + 1; i < lines.length && taken < maxLines; i++) {
    const l = lines[i];
    if (l.y0 - lastY > maxGap) break;
    const right = Number.isFinite(hit.right) ? hit.right : hit.x1 + 500;
    const ws = l.words.filter((w) => w.x0 >= hit.x0 - pad && w.x0 < right);
    if (!ws.length) {
      if (out.length) break;
      continue;
    }
    const text = ws.map((w) => w.text).join(" ");
    if (opts.stop && opts.stop.test(text)) break;
    out.push(...ws);
    lastY = l.y1;
    taken++;
  }
  if (!out.length) return null;
  return { text: out.map((w) => w.text).join(" ").trim(), conf: Math.min(...out.map((w) => w.conf)) / 100 };
}

/** Same line, right of the label ("Label : value" layouts). */
export function valueRight(lines: OcrLine[], hit: Hit, maxDx = 260): { text: string; conf: number } | null {
  const ws: OcrWord[] = [];
  let prev = hit.x1;
  for (const w of lines[hit.line].words.filter((x) => x.x0 > hit.x1)) {
    if (w.text === ":" || w.text === "：") {
      prev = w.x1;
      continue;
    }
    if (w.x0 - prev > (ws.length ? 80 : maxDx)) break;
    ws.push(w);
    prev = w.x1;
  }
  if (!ws.length) return null;
  return { text: ws.map((w) => w.text).join(" ").replace(/^[:\s]+/, "").trim(), conf: Math.min(...ws.map((w) => w.conf)) / 100 };
}

type FieldSpec = {
  path: [string, string];
  label: RegExp;
  kind: "text" | "number" | "date" | "yesno" | "pincode" | "coord" | "status";
  right?: boolean;
  maxLines?: number;
};

const LABEL_STOP = /\b(Name|Number|Area|Date|Type|Details|Status|Authority|District|Taluka|Village|Pin ?Code|Latitude|Longitude|Locality|Street|Registration|Applied|Mts)\b/;

/** Label → schema path. Labels follow the MahaRERA public project view. */
export const FIELD_SPECS: FieldSpec[] = [
  { path: ["basic", "projectStatus"], label: /(?:Pro)?ject\s+Status/i, kind: "status" },
  { path: ["basic", "projectName"], label: lab("Project Name"), kind: "text" },
  { path: ["basic", "projectType"], label: lab("Project Type"), kind: "text" },
  { path: ["basic", "projectLocation"], label: lab("Project Location"), kind: "text" },
  { path: ["basic", "planningAuthority"], label: /^Planning\s+Authority\b/i, kind: "text" },
  { path: ["land", "ctsSurveyNo"], label: /Final\s+Plot\b.*?Survey\s*Number|CTS\s*Number|Survey\s*Number/i, kind: "text" },
  { path: ["land", "approvedLayoutAreaSqm"], label: lab("Total Land Area of Approved Layout"), kind: "number" },
  { path: ["land", "projectLandAreaSqm"], label: lab("Land Area for Project"), kind: "number" },
  { path: ["land", "permissibleBuiltupSqm"], label: /Permissible\s+Built.?up/i, kind: "number" },
  { path: ["land", "sanctionedBuiltupSqm"], label: /Sanctioned\s+Built.?up/i, kind: "number", maxLines: 2 },
  { path: ["land", "rgOpenSpaceSqm"], label: /Aggregate\s+area|recreational\s+open\s+space/i, kind: "number", maxLines: 2 },
  { path: ["address", "street"], label: lab("Street Name"), kind: "text", right: true },
  { path: ["address", "locality"], label: /^Locality\b/i, kind: "text", right: true },
  { path: ["address", "district"], label: /^District\b/i, kind: "text", right: true },
  { path: ["address", "taluka"], label: /^Taluka\b/i, kind: "text", right: true },
  { path: ["address", "village"], label: /^Village\b/i, kind: "text", right: true },
  { path: ["address", "pincode"], label: /^Pin\s*Code\b/i, kind: "pincode", right: true },
  { path: ["address", "latitude"], label: /\bLatitude\b/i, kind: "coord" },
  { path: ["address", "longitude"], label: /\bLongitude\b/i, kind: "coord" },
];

function typed(kind: FieldSpec["kind"], raw: string): string | null {
  const s = raw.replace(/[|‘’'"“”]/g, "").trim();
  if (!s) return null;
  switch (kind) {
    case "number": {
      const m = /-?\d[\d,]*(?:\.\d+)?/.exec(s);
      return m && parseNumber(m[0]) != null ? m[0] : null;
    }
    case "date": {
      const m = /\d{1,2}\/\d{1,2}\/\d{4}/.exec(s);
      return m && parseDate(m[0]) ? m[0] : null;
    }
    case "yesno":
      return parseYesNo(s.split(/\s/)[0]) == null ? null : s.split(/\s/)[0];
    case "pincode": {
      const m = /\b[1-9]\d{5}\b/.exec(s);
      return m ? m[0] : null;
    }
    case "coord": {
      const m = /-?\d{1,3}\.\d{3,}/.exec(s);
      return m ? m[0] : null;
    }
    case "status": {
      const m = /\b(Active|Completed|Lapsed|Ongoing|Revoked|Deregistered|Abeyance|New|Registered)\b/i.exec(s);
      return m ? m[1][0].toUpperCase() + m[1].slice(1).toLowerCase() : null;
    }
    default:
      return s.length > 1 ? s : null;
  }
}

export type OcrParse = { payload: Record<string, unknown>; found: number; expected: number; confidence: Record<string, number> };

/** Minimum OCR word confidence (0–1) for a value to be kept. */
export const MIN_WORD_CONF = 0.6;

export function parseMahaReraOcr(words: OcrWord[], meta: { file: string; viewId: string | null; width: number; height: number; tiles: number }): OcrParse {
  const lines = toLines(words);
  const text = lines.map((l) => l.text).join("\n");
  const payload: Record<string, Record<string, unknown>> = { basic: {}, land: {}, address: {}, promoter: {}, litigation: {}, financialEncumbrance: {} };
  const unreadable: { field: string; tile: number | null; reason: string; candidate: string | null }[] = [];
  const confidence: Record<string, number> = {};
  let found = 0;
  const set = (sec: string, key: string, v: string | null, conf: number, candidate: string | null, reason: string) => {
    const path = `${sec}.${key}`;
    if (v != null && conf >= MIN_WORD_CONF) {
      payload[sec][key] = v;
      confidence[path] = Math.round(conf * 100) / 100;
      found++;
    } else {
      payload[sec][key] = null;
      unreadable.push({ field: path, tile: null, reason: v != null ? `OCR confidence ${Math.round(conf * 100)}% below ${MIN_WORD_CONF * 100}%` : reason, candidate: v ?? candidate });
    }
  };

  // Registration number + date ("Registration Number : P5… Date of Registration : dd/mm/yyyy").
  const reg = findRegistrationNo(text);
  set("basic", "registrationNumber", reg, reg ? 0.9 : 0, null, "registration number not found");
  const rd = /Date\s+of\s+Registration\s*[:;]?\s*(\d{1,2}\/\d{1,2}\/\d{4})/i.exec(text);
  set("basic", "registrationDate", rd && parseDate(rd[1]) ? rd[1] : null, 0.85, null, "label not found");

  // Completion dates: the line after "Proposed Completion Date (Original … (Revised" holds up to two dates in order.
  const pc = findLabel(lines, lab("Proposed Completion Date"));
  if (pc) {
    const dates: string[] = [];
    for (let i = pc.line + 1; i < Math.min(lines.length, pc.line + 4) && dates.length < 2; i++) {
      for (const m of lines[i].text.matchAll(/\b\d{1,2}\/\d{1,2}\/\d{4}\b/g)) if (parseDate(m[0])) dates.push(m[0]);
    }
    const revisedLabel = /Revised/i.test(lines[pc.line].text);
    set("basic", "originalCompletion", dates[0] ?? null, 0.75, null, "date not found below label");
    if (revisedLabel) set("basic", "revisedCompletion", dates[1] ?? null, 0.75, null, "date not found below label");
  } else {
    set("basic", "originalCompletion", null, 0, null, "label not found");
  }

  for (const f of FIELD_SPECS) {
    const hit = findLabel(lines, f.label);
    if (!hit) {
      set(f.path[0], f.path[1], null, 0, null, "label not found");
      continue;
    }
    const v = f.right ? valueRight(lines, hit) : valueBelow(lines, hit, { maxLines: f.maxLines ?? 1, stop: f.kind === "text" ? LABEL_STOP : undefined });
    const t = v ? typed(f.kind, v.text) : null;
    set(f.path[0], f.path[1], t, v?.conf ?? 0, v?.text ?? null, v ? `value "${v.text}" failed the ${f.kind} check` : "no value under the label");
  }

  // Promoter name/type ("Promoter Name …" / "Type …" in the Promoter Details card).
  const pn = findLabel(lines, /Promoter\s+Name|Name\s+of\s+(the\s+)?(Company|Partnership|Firm|Promoter)/i);
  const pnv = pn ? valueRight(lines, pn) ?? valueBelow(lines, pn) : null;
  set("promoter", "name", pnv?.text && pnv.text.length > 2 ? pnv.text : null, pnv?.conf ?? 0, null, "label not found");
  const typeM = /\bType\s*[:;]?\s*[‘'"]?(Company|Partnership|Limited Liability Partnership|Individual|Society|Trust|Proprietorship|LLP|Government)/i.exec(text);
  set("promoter", "type", typeM ? typeM[1] : null, 0.7, null, "label not found");

  // Yes/No answers near their questions.
  const yn = (re: RegExp, sec: string) => {
    const h = findLabel(lines, re);
    if (!h) return set(sec, "answer", null, 0, null, "question not found");
    const right = valueRight(lines, h, 600);
    const below = valueBelow(lines, h, { pad: 400, maxLines: 1 });
    const t = (right && typed("yesno", right.text)) ?? (below && typed("yesno", below.text));
    set(sec, "answer", t, (right ?? below)?.conf ?? 0, (right ?? below)?.text ?? null, "Yes/No not found next to the question");
  };
  yn(/litigation/i, "litigation");
  yn(/encumbrance/i, "financialEncumbrance");

  const expected = 2 + 2 + FIELD_SPECS.length + 2 + 2;
  return {
    payload: {
      file: meta.file, viewId: meta.viewId,
      image: { kind: "screenshot", source: "MahaRERA public project view (OCR, tesseract)", width: meta.width, height: meta.height, tilesRead: meta.tiles },
      ...payload, unreadable,
      otherObservations: [`OCR parse: ${found} of ${expected} fields found; values below ${MIN_WORD_CONF * 100}% word confidence are left null.`],
    },
    found, expected, confidence,
  };
}

/** Field accuracy of an OCR payload against a reference payload (normalized comparison over the OCR field list). */
export function compareFields(ocr: Record<string, unknown>, ref: Record<string, unknown>, paths: string[], norm: (path: string, v: unknown) => string | null) {
  const rows = paths.map((p) => {
    const get = (o: Record<string, unknown>) => p.split(".").reduce<unknown>((a, k) => (a && typeof a === "object" ? (a as Record<string, unknown>)[k] : undefined), o);
    const a = norm(p, get(ocr)), b = norm(p, get(ref));
    return { path: p, ocr: a, ref: b, match: a != null && b != null && a.toUpperCase().replace(/\s+/g, " ") === b.toUpperCase().replace(/\s+/g, " ") };
  });
  const comparable = rows.filter((r) => r.ref != null);
  return {
    rows,
    refFields: comparable.length,
    found: comparable.filter((r) => r.ocr != null).length,
    correct: comparable.filter((r) => r.match).length,
    wrong: comparable.filter((r) => r.ocr != null && !r.match).length,
    accuracy: comparable.length ? Math.round((comparable.filter((r) => r.match).length / comparable.length) * 1000) / 10 : 0,
    precision: comparable.filter((r) => r.ocr != null).length ? Math.round((comparable.filter((r) => r.match).length / comparable.filter((r) => r.ocr != null).length) * 1000) / 10 : 0,
  };
}

export const OCR_COMPARE_PATHS = [
  "basic.registrationNumber", "basic.registrationDate", "basic.projectStatus", "basic.projectName", "basic.projectType", "basic.originalCompletion", "basic.revisedCompletion",
  "basic.planningAuthority", "land.ctsSurveyNo", "land.approvedLayoutAreaSqm", "land.projectLandAreaSqm", "land.permissibleBuiltupSqm", "land.sanctionedBuiltupSqm",
  "land.rgOpenSpaceSqm", "address.pincode", "address.district", "address.taluka", "address.village", "address.locality", "address.street", "address.latitude",
  "address.longitude", "promoter.name", "promoter.type", "litigation.answer", "financialEncumbrance.answer",
];
