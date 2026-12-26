/**
 * One-line, human address for a project (owner request 2026-11-18), e.g.
 *   "Bhoomi Park Road, Malad West, Mumbai 400095" or "Siddharth Nagar, Goregaon West, Mumbai 400104".
 *
 * Pure (no DB access): used by the project page header, the explore result card and the map popup.
 * Best available data, in order:
 *  1. the MahaRERA address (rera_project_details street / locality / village / pincode, from the manual assessment);
 *  2. projects.address;
 *  3. taluka + district (+ pincode).
 * The MahaRERA "taluka" is not used as the place: Borivali taluka also covers Malad, Kandivali and Goregaon, so the
 * locality wins and the suburb (with East/West) comes from the text, or from the pincode when the text has none.
 */
import { areaInText, areaOfPincode } from "./area-rank";

export type ReraAddress = {
  street?: string | null;
  locality?: string | null;
  village?: string | null;
  taluka?: string | null;
  district?: string | null;
  pincode?: string | null;
};

export type AddressInput = {
  rera?: ReraAddress | null;
  address?: string | null;
  taluka?: string | null;
  district?: string | null;
  pincode?: string | null;
};

const JUNK = /^(na|n\.a\.?|n\/a|null|nil|none|not applicable|-+|\.+|0+)$/i;
const NOISE = /^(mumbai|greater mumbai|maharashtra|india|mumbai suburban|mumbai city|bombay)$/i;
// Other suburbs that commonly appear in MahaRERA localities (direction kept when given).
const OTHER_SUBURBS = ["Dahisar", "Bhayandar", "Mira Road", "Santacruz", "Vile Parle", "Bandra", "Khar", "Ghatkopar", "Kurla", "Mulund", "Bhandup", "Vikhroli", "Chembur", "Dadar", "Matunga", "Powai"];

/** Collapses whitespace and stray punctuation; null for empty / "NA" / "null". */
export function cleanPart(s: string | null | undefined): string | null {
  if (s == null) return null;
  const t = String(s).replace(/\s+/g, " ").replace(/^[\s,.;:-]+|[\s,;:-]+$/g, "").trim();
  return !t || JUNK.test(t) ? null : t;
}

/** Title-cases text written in all caps or all lower case; mixed-case text is kept as written. */
export function titleCase(s: string): string {
  const letters = s.replace(/[^A-Za-z]/g, "");
  if (!letters || (letters !== letters.toUpperCase() && letters !== letters.toLowerCase())) return s;
  return s.toLowerCase().replace(/(^|[\s(/.-])([a-z])/g, (_, p: string, c: string) => p + c.toUpperCase())
    // Short road abbreviations stay upper case: "S V Road", "S.V. Road", "L.B.S. Marg", "CTS".
    .replace(/\b(Cts|Rsc|Lbs|Sv|Mg|Jvlr|Weh|Bmc|Mhada|Sra|Chs|Chsl)\b/g, (m) => m.toUpperCase());
}

type Suburb = { name: string; side: "East" | "West" | null };

const SIDE_RX = String.raw`\s*(?:\(\s*)?(?:-\s*)?(west|east|w|e)\b\.?(?:\s*\))?`;
// Suburb names only (not the places inside them, such as Malvani or Charkop, which stay as localities).
const SUBURB_PATTERNS: Array<{ name: string; pattern: string }> = [
  { name: "Malad", pattern: String.raw`mal(?:a|aa)?d|maldad` },
  { name: "Kandivali", pattern: String.raw`kandi[vw]a?l?i` },
  { name: "Goregaon", pattern: String.raw`gor[ae]?g(?:a|o)(?:o|a)?n|goregaum` },
  { name: "Jogeshwari", pattern: String.raw`joges?h?w[ae]?[ae]?ri` },
  { name: "Andheri", pattern: String.raw`andh?eri` },
  { name: "Borivali", pattern: String.raw`bori[vw]a?l?i` },
  ...OTHER_SUBURBS.map((n) => ({ name: n, pattern: n.toLowerCase().replace(/\s+/g, String.raw`\s*`) })),
];
/** Leftovers that are not a place on their own ("Village (South)" after removing "Malad"). */
const FILLER = /^(?:\(?\s*(?:village|vill|at|north|south|near|off|opp|post|taluka|w|e)\s*\)?\.?\s*)+$/i;

/** Finds "<suburb> [East|West]" in a part; returns the suburb and the part without it. */
function extractSuburb(part: string): { suburb: Suburb | null; rest: string } {
  for (const s of SUBURB_PATTERNS) {
    const re = new RegExp(String.raw`\b(?:${s.pattern})\b(?:${SIDE_RX})?`, "i");
    const m = part.match(re);
    if (!m) continue;
    const sideRaw = m[1]?.toLowerCase();
    const side = sideRaw ? (sideRaw.startsWith("w") ? "West" : "East") : null;
    const rest = (part.slice(0, m.index) + " " + part.slice((m.index ?? 0) + m[0].length)).replace(/\s+/g, " ").replace(/^[\s,.-]+|[\s,.-]+$/g, "").trim();
    return { suburb: { name: s.name, side }, rest };
  }
  return { suburb: null, rest: part };
}

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

function joinCity(parts: string[], city: string | null, pincode: string | null): string | null {
  const tail = [city, pincode].filter(Boolean).join(" ");
  const out = [...parts, ...(tail ? [tail] : [])];
  return out.length ? out.join(", ") : null;
}

function cityOf(district: string | null | undefined, taluka: string | null | undefined): string | null {
  const d = cleanPart(district);
  if (!d || /mumbai/i.test(d)) return "Mumbai";
  return titleCase(cleanPart(taluka) ?? d);
}

function fromRera(r: ReraAddress, fallbackPincode: string | null): string | null {
  const pincode = cleanPart(r.pincode) ?? fallbackPincode;
  const taluka = cleanPart(r.taluka);
  const raw = [r.street, r.locality].flatMap((x) => (cleanPart(x) ?? "").split(/\s*,\s*/)).map(cleanPart).filter((x): x is string => !!x);
  const village = cleanPart(r.village);
  let suburb: Suburb | null = null;
  const parts: string[] = [];
  const seen = new Set<string>();
  const add = (p: string) => {
    const k = key(p);
    if (!k || seen.has(k) || NOISE.test(p) || /^\d+$/.test(p) || (pincode && k === pincode)) return;
    // Drops a part already contained in a longer one ("Malvani" after "Malvani Squatter Colony").
    if ([...seen].some((s) => s.includes(k) && k.length >= 4)) return;
    seen.add(k);
    parts.push(titleCase(p));
  };
  for (const part of raw) {
    const { suburb: s, rest } = extractSuburb(part.replace(/\b(mumbai|maharashtra)\b\.?/gi, " ").trim());
    if (s && (!suburb || (!suburb.side && s.side && s.name === suburb.name))) suburb = s;
    if (rest && !FILLER.test(rest)) add(rest);
  }
  // The MahaRERA taluka is not a place name: a bare "Borivali" (taluka) is dropped when the pincode says otherwise.
  const pin = areaOfPincode(pincode);
  if (suburb && taluka && key(suburb.name) === key(taluka) && !suburb.side && pin && pin.area.label !== suburb.name) suburb = null;
  if (!suburb && pin) suburb = { name: pin.area.label, side: pin.side };
  else if (suburb && !suburb.side && pin && pin.area.label === suburb.name) suburb = { ...suburb, side: pin.side };
  if (!suburb && village && !/corp|\(\d+\)/i.test(village) && key(village) !== key(taluka ?? "") && !parts.length) add(village);
  // Drops parts that only repeat the taluka ("Borivali" when the place is Malad West).
  const kept = parts.filter((p) => !(taluka && key(p) === key(taluka) && suburb && key(suburb.name) !== key(taluka)));
  if (suburb) {
    const s = suburb.side ? `${suburb.name} ${suburb.side}` : suburb.name;
    if (!kept.some((p) => key(p) === key(s))) kept.push(s);
  }
  if (!kept.length) return null;
  return joinCity(kept, cityOf(r.district, r.taluka), pincode);
}

/** "Bhoomi Park Road, Malad West, Mumbai 400095". Null only when nothing at all is known. */
export function formatProjectAddress(input: AddressInput): string | null {
  const pincode = cleanPart(input.pincode);
  if (input.rera) {
    const r = fromRera(input.rera, pincode);
    if (r) return r;
  }
  const a = cleanPart(input.address);
  if (a) {
    const parts = a.split(/\s*,\s*/).map(cleanPart).filter((x): x is string => !!x && !/^(maharashtra|india)$/i.test(x));
    const deduped = parts.filter((p, i) => parts.findIndex((q) => key(q) === key(p)) === i).map(titleCase);
    // A trailing bare pincode joins the city: "Khar, Mumbai, 400052" -> "Khar, Mumbai 400052".
    const last = deduped.at(-1);
    if (last && /^\d{6}$/.test(last) && deduped.length > 1) {
      deduped.pop();
      deduped[deduped.length - 1] = `${deduped.at(-1)} ${last}`;
    }
    if (deduped.length) return deduped.join(", ");
  }
  const t = cleanPart(input.taluka), d = cleanPart(input.district);
  // In Mumbai the registry taluka (e.g. Borivali) is not the place; a known pincode names the suburb instead.
  const pin = areaOfPincode(pincode);
  if (pin && (!d || /mumbai/i.test(d))) return `${pin.area.label} ${pin.side}, Mumbai ${pincode}`;
  const place = [t, d && key(d) !== key(t ?? "") ? d : null].filter(Boolean) as string[];
  if (!place.length) return pincode ? `Pincode ${pincode}` : null;
  return [place.join(", "), pincode].filter(Boolean).join(" ");
}

// City / district / state words that are dropped from the short form (the place is the locality and suburb).
const CITY_WORDS = /^(mumbai|greater mumbai|navi mumbai|mumbai suburban|mumbai city|thane|palghar|raigad|maharashtra|india|bombay)$/i;

/**
 * Short address for search suggestions and other one-glance places (owner request 2026-11-18), e.g.
 * "Bhoomi Park Road, Malad West": locality + suburb (with East/West), no city, no pincode. Built from the same
 * data as formatProjectAddress; null only when nothing is known. Keeps at most the last two place parts.
 */
export function formatShortAddress(input: AddressInput): string | null {
  const full = formatProjectAddress(input);
  if (!full) return null;
  if (/^Pincode \d{6}$/.test(full)) return null;
  const raw = full.split(/\s*,\s*/);
  const parts = raw
    .map((p) => p.replace(/\s*\b\d{6}\b\s*$/, "").trim())
    .filter((p) => p && !/^\d+$/.test(p));
  const places = parts.filter((p) => !CITY_WORDS.test(p));
  const kept = places.length ? places : parts.slice(0, 1);
  if (!kept.length) return null;
  return kept.slice(-2).join(", ");
}

/**
 * Display label for a Locality (PIN code area) option: the known suburb with its side when the pincode is one of
 * the curated priority areas ("Malad West · 400064"), else the PIN code alone ("PIN 400703"). Never guessed.
 */
export function pincodeLabel(pincode: string, knownName?: string | null): string {
  const pin = areaOfPincode(pincode);
  if (pin) return `${pin.area.label} ${pin.side} · ${pincode}`;
  const name = cleanPart(knownName);
  return name ? `${titleCase(name)} · ${pincode}` : `PIN ${pincode}`;
}

/** "±400 m" / "±1.5 km". */
export function formatAccuracy(m: number): string {
  if (m < 1000) return `±${Math.round(m)} m`;
  const km = Math.round(m / 100) / 10;
  return `±${km.toLocaleString("en-IN")} km`;
}

/** Locations coarser than this are shown as approximate (owner request 2026-11-18). */
export const APPROX_ACCURACY_M = 250;

/** "Location approximate (±1 km)" when the stored accuracy is coarser than 250 m, else null. */
export function approximateLabel(accuracyM: number | null | undefined): string | null {
  const m = Number(accuracyM);
  return accuracyM != null && Number.isFinite(m) && m > APPROX_ACCURACY_M ? `Location approximate (${formatAccuracy(m)})` : null;
}

export { areaInText };
