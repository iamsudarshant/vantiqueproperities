/**
 * QPR / Form 1-2-3 text parser (Agent B). Pure; unit-tested with synthetic fixtures (qpr.test.ts).
 *
 * Extracts only CLEARLY LABELLED values from PDF text:
 *   quarter           "Quarter ending 30/09/2025", "Quarter ended September 2025", "Quarter: July – September 2025", "2025-Q3"
 *   construction_pct  "Percentage of completion of the project : 62.5 %", "Overall progress (%) : 62.5"
 *   units_booked      "Number of apartments booked/sold : 148", "Units booked : 148"
 *   funds_utilised    "Amount utilised from the designated account (Rs.) : 45,60,00,000", "Funds utilised : Rs. 45.6 crore"
 * Never guesses: a missing label, an out-of-range value, a quarter-end month that isn't Mar/Jun/Sep/Dec, an ambiguous
 * "Q3 FY26" notation, or two different values for the same field all yield null (with a note explaining why).
 */

export type QprField = "quarter" | "constructionPct" | "unitsBooked" | "fundsUtilised";
export type QprParse = {
  quarter: string | null;          // 'YYYY-Qn' (calendar quarter), matches qpr.quarter CHAR(7)
  constructionPct: number | null;  // 0–100
  unitsBooked: number | null;
  fundsUtilised: number | null;    // rupees
  evidence: Partial<Record<QprField, string>>;
  notes: string[];
};

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
  aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
const MONTH_RE = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";

type Hit<T> = { value: T; snippet: string };

function snippet(text: string, m: RegExpExecArray): string {
  return text.slice(Math.max(0, m.index), Math.min(text.length, m.index + m[0].length)).replace(/\s+/g, " ").trim().slice(0, 200);
}

function collect<T>(text: string, patterns: RegExp[], parse: (m: RegExpExecArray) => T | null): Hit<T>[] {
  const hits: Hit<T>[] = [];
  for (const p of patterns) {
    const re = new RegExp(p.source, p.flags.includes("g") ? p.flags : `${p.flags}g`);
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const v = parse(m);
      if (v != null) hits.push({ value: v, snippet: snippet(text, m) });
      if (m[0].length === 0) re.lastIndex++;
    }
  }
  return hits;
}

/** One distinct value → that value; zero → null; several distinct → null + note. */
function single<T>(hits: Hit<T>[], field: QprField, label: string, out: QprParse): T | null {
  const distinct = [...new Map(hits.map((h) => [String(h.value), h])).values()];
  if (distinct.length === 0) {
    out.notes.push(`${label}: no clearly labelled value found.`);
    return null;
  }
  if (distinct.length > 1) {
    out.notes.push(`${label}: conflicting values (${distinct.map((d) => String(d.value)).join(", ")}); left empty for manual entry.`);
    return null;
  }
  out.evidence[field] = distinct[0].snippet;
  return distinct[0].value;
}

const quarterOfEndMonth = (month: number, year: number) =>
  [3, 6, 9, 12].includes(month) && year >= 2017 && year <= 2100 ? `${year}-Q${month / 3}` : null;

function parseAmount(num: string, unit: string | undefined, headerUnit: string | undefined): number | null {
  const n = Number(num.replace(/,/g, ""));
  if (!Number.isFinite(n) || n < 0) return null;
  const u = (unit || headerUnit || "").toLowerCase();
  const mult = /^cr/.test(u) ? 1e7 : /^(lakh|lac)/.test(u) ? 1e5 : 1;
  const v = Math.round(n * mult);
  return v <= 9e15 ? v : null;
}

export function parseQpr(raw: string): QprParse {
  const out: QprParse = { quarter: null, constructionPct: null, unitsBooked: null, fundsUtilised: null, evidence: {}, notes: [] };
  // Keep line breaks (labels and values must sit on one line); normalise spaces and dashes.
  const text = String(raw ?? "").replace(/\r/g, "").replace(/[‒-―]/g, "-").replace(/[ \t ]+/g, " ");

  /* ---- Quarter ---- */
  const quarterHits = collect<string>(text, [
    // Quarter ending 30/09/2025 · Quarter ended on 30-09-2025
    /quarter\s+(?:ending|ended|end)\s*(?:on|date)?\s*[:\-]?\s*(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})/i,
  ], (m) => quarterOfEndMonth(Number(m[2]), Number(m[3])));
  quarterHits.push(...collect<string>(text, [
    // Quarter ending September 2025 · Quarter ended 30th September, 2025
    new RegExp(`quarter\\s+(?:ending|ended|end)\\s*(?:on)?\\s*[:\\-]?\\s*(?:\\d{1,2}(?:st|nd|rd|th)?\\s+)?${MONTH_RE}\\s*,?\\s*(\\d{4})`, "i"),
  ], (m) => quarterOfEndMonth(MONTHS[m[1].toLowerCase()] ?? 0, Number(m[2]))));
  quarterHits.push(...collect<string>(text, [
    // Quarter: July - September 2025 · Quarter (Jul to Sep 2025)
    new RegExp(`quarter\\s*(?:period)?\\s*[:\\-(]?\\s*${MONTH_RE}\\s*(?:-|to)\\s*${MONTH_RE}\\s*,?\\s*(\\d{4})`, "i"),
  ], (m) => {
    const a = MONTHS[m[1].toLowerCase()], b = MONTHS[m[2].toLowerCase()];
    return a && b && b - a === 2 && a % 3 === 1 ? quarterOfEndMonth(b, Number(m[3])) : null;
  }));
  quarterHits.push(...collect<string>(text, [/\b(20\d{2})-Q([1-4])\b/], (m) => `${m[1]}-Q${m[2]}`));
  if (!quarterHits.length && /\bQ[1-4]\s*(?:FY|F\.Y\.)\s*\d{2,4}\b/i.test(text)) {
    out.notes.push("Quarter: only a financial-year quarter (e.g. Q3 FY26) found; calendar quarter not inferred.");
  }
  out.quarter = single(quarterHits, "quarter", "Quarter", out);

  /* ---- % completion (overall, not per-task rows) ---- */
  const NUM = "(\\d{1,3}(?:\\.\\d{1,2})?)";
  const pctHits = collect<number>(text, [
    // Percentage of completion of the project : 62.5 %
    new RegExp(`percentage\\s+of\\s+(?:overall\\s+)?(?:completion|work\\s+(?:completed|done))(?:\\s+of\\s+(?:the\\s+)?(?:project|building|works?))?\\s*[:\\-]?\\s*${NUM}\\s*%`, "i"),
    // Overall percentage of work done : 62.5% · Overall progress : 62.5 % · Total completion: 62.5%
    new RegExp(`(?:overall|total|aggregate)\\s+(?:percentage\\s+of\\s+)?(?:physical\\s+)?(?:work\\s+)?(?:completion|completed|progress|work\\s+done)(?:\\s+of\\s+(?:the\\s+)?project)?\\s*[:\\-]?\\s*${NUM}\\s*%`, "i"),
    // Overall progress (%) : 62.5   (unit in the label)
    new RegExp(`(?:overall|total|aggregate)\\s+(?:physical\\s+)?(?:completion|progress|work\\s+done)\\s*\\((?:in\\s+)?%\\)\\s*[:\\-]?\\s*${NUM}(?!\\s*[\\d.,])`, "i"),
  ], (m) => {
    const v = Number(m[1]);
    return v >= 0 && v <= 100 ? v : null;
  });
  out.constructionPct = single(pctHits, "constructionPct", "% completion", out);

  /* ---- Units booked ---- */
  const bookedHits = collect<number>(text, [
    /(?:total\s+)?(?:number|no\.?)\s+of\s+(?:apartments|flats|units|apartments\s*\/\s*units|units\s*\/\s*apartments)\s+(?:booked|sold|booked\s*\/\s*sold|sold\s*\/\s*booked|booked\s+or\s+sold)(?:\s+(?:till|up\s*to|as\s+on)\s+(?:date|the\s+end\s+of\s+(?:the\s+)?quarter))?\s*[:\-]?\s*(\d[\d,]*)(?![\d.%])/i,
    /(?:apartments|flats|units)\s+(?:booked|sold|booked\s*\/\s*sold)\s*[:\-]\s*(\d[\d,]*)(?![\d.%])/i,
  ], (m) => {
    const v = Number(m[1].replace(/,/g, ""));
    return Number.isInteger(v) && v >= 0 && v < 1_000_000 ? v : null;
  });
  out.unitsBooked = single(bookedHits, "unitsBooked", "Units booked", out);

  /* ---- Funds utilised (rupees) ---- */
  const fundsHits = collect<number>(text, [
    new RegExp(
      "(?:total\\s+)?(?:amount|funds?)\\s+(?:utili[sz]ed|withdrawn|spent)" +
        "(?:\\s+(?:from|out\\s+of)\\s+(?:the\\s+)?(?:designated|separate|rera|project)\\s+(?:bank\\s+)?(?:account|a\\/c))?" +
        "(?:\\s+(?:till\\s+date|so\\s+far|up\\s*to\\s+(?:the\\s+)?(?:end\\s+of\\s+)?(?:this\\s+|the\\s+)?quarter))?" +
        "\\s*(?:\\((?:in\\s+)?(?:rs\\.?|inr|₹)\\s*(?:in\\s+)?(lakhs?|lacs?|crores?)?\\))?" +
        "\\s*[:\\-]?\\s*(?:rs\\.?|inr|₹)?\\s*(\\d[\\d,]*(?:\\.\\d+)?)\\s*(lakhs?|lacs?|crores?|cr\\b)?(?!\\s*%)",
      "i",
    ),
  ], (m) => parseAmount(m[2], m[3], m[1]));
  out.fundsUtilised = single(fundsHits, "fundsUtilised", "Funds utilised", out);

  return out;
}

/** True when at least one value besides the quarter was found (a qpr row is worth writing). */
export function hasQprValues(p: QprParse): boolean {
  return p.quarter != null && (p.constructionPct != null || p.unitsBooked != null || p.fundsUtilised != null);
}
