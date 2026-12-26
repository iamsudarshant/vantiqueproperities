/**
 * Brand linking: suggest which promoters (legal entities, often single-project SPVs) market under one brand,
 * so that every project of a brand gets the same map badge. Pure functions, no I/O.
 *
 * Signals (real data only):
 *   1. name_token      - promoter names starting with the same distinctive first word (MARATHON …, GODREJ …).
 *   2. project_brand   - an SPV whose own name lacks the brand, but whose projects are named after it
 *                        ("Piramal Aranya" under Glider Buildcon Realtors), when a promoter with that brand
 *                        in its name exists.
 *   3. shared_director - promoters sharing a director (DIN), when promoter_directors is populated.
 * (A shared CIN *prefix* is not a signal: it encodes listing status, industry, state and year, not ownership.)
 *
 * "Clear" cases (seedable without an editor) are deliberately narrow; everything else is only a suggestion.
 */
import { inferPromoterType, normalisePromoterName } from "./normalise";

/** First words that do not identify a brand: deities and honorifics, common English/Indian words, trade words. */
export const BRAND_STOP = new Set([
  // honorifics, deities, auspicious words
  "SHREE", "SHRI", "SRI", "SHREEJI", "SAI", "OM", "AUM", "JAI", "JAY", "SHIV", "SHIVAM", "SHIVA", "BALAJI", "GANESH", "GANESHA", "GANPATI", "GAJANAN",
  "LAXMI", "LAKSHMI", "MAHALAXMI", "MAHALAKSHMI", "KRISHNA", "RAM", "RAMA", "HARI", "HANUMAN", "MARUTI", "VINAYAK", "SIDDHIVINAYAK", "SIDDHI", "RIDDHI",
  "MAHAVIR", "ARIHANT", "NAVKAR", "SWASTIK", "SAMARTH", "SADGURU", "GURUKRUPA", "GURU", "SHUBH", "SHUBHAM", "LABH", "MANGAL", "BHAGWATI", "BHAVANI",
  "DURGA", "AMBIKA", "TULSI", "SAIBABA", "DATTA", "DATTATRAY", "VITTHAL", "PANDURANG", "MAULI", "ASHAPURA", "MOMAI", "SATYAM", "SHIVSHAKTI", "SHAKTI",
  "NEELKANTH", "NILKANTH", "OMKAR", "SHRADDHA", "SHREENATH", "SHRINATH", "SHREEJEE", "JALARAM", "MATRUKRUPA", "MATOSHREE", "AAI", "KULSWAMINI",
  // common words used by many unrelated firms
  "NEW", "THE", "STAR", "SPACE", "SPACES", "PRIME", "ROYAL", "METRO", "DREAM", "DREAMS", "UNIQUE", "GREEN", "SILVER", "GOLD", "GOLDEN", "PLATINUM",
  "CRYSTAL", "DIVINE", "SUPREME", "ELITE", "GLOBE", "GLOBAL", "CITY", "EARTH", "BLUE", "APEX", "EMPIRE", "FORTUNE", "SUNRISE", "SUN", "SKYLINE",
  "SKY", "TODAY", "NINE", "VASTU", "HOME", "HOMES", "DEEP", "DEV", "BHARAT", "INDIA", "INDIAN", "NATIONAL", "MODERN", "PARADISE", "PARK", "PEARL",
  "UNITED", "UNITY", "VISION", "VICTORY", "PRIDE", "LUCKY", "HAPPY", "FIRST", "SUPER", "GRAND", "GREAT", "GALAXY", "PLANET", "OCEAN", "RIVER",
  "LOTUS", "ROSE", "TRUST", "CORNER", "CORNERSTONE", "LANDMARK", "MILESTONE", "HORIZON", "INFINITY", "ETERNITY", "NEST", "HAVEN", "TOWER", "TOWERS",
  "BUILDERS", "BUILDER", "DEVELOPERS", "DEVELOPER", "CONSTRUCTION", "CONSTRUCTIONS", "REALTY", "REALTORS", "ESTATE", "ESTATES", "PROPERTIES", "PROPERTY",
  "ENTERPRISES", "ENTERPRISE", "ASSOCIATES", "INFRA", "INFRASTRUCTURE", "HOUSING", "PROJECTS", "VENTURES", "GROUP", "LAND", "LANDS", "BUILDCON",
  "NAVI", "MUMBAI", "THANE", "KALYAN", "VASAI", "VIRAR", "PANVEL", "BHIWANDI", "DOMBIVLI", "MIRA", "BORIVALI", "ANDHERI", "CHARKOP", "MALAD",
  "KANDIVALI", "GOREGAON", "DAHISAR", "MULUND", "POWAI", "WORLI", "DADAR", "BANDRA", "KHAR", "SANTACRUZ", "KURLA", "CHEMBUR", "GHATKOPAR", "SION",
  "MAHARASHTRA", "KONKAN", "SAHYADRI", "SAGAR", "AL", "MS", "MESSRS",
  // more common English words, numbers, directions, colours, gems, places abroad (used by many unrelated firms)
  "ONE", "TWO", "THREE", "FOUR", "FIVE", "SIX", "SEVEN", "EIGHT", "TEN", "TWENTY", "NORTH", "SOUTH", "EAST", "WEST", "WESTERN", "EASTERN", "WHITE",
  "BLACK", "RED", "BEAUTY", "BUILDING", "CHOICE", "COMFORT", "COURTYARD", "CRESCENT", "CREST", "CROWN", "DELTA", "EXPRESS", "FAITH", "GRACE",
  "HARBOUR", "HERITAGE", "IDEAL", "IMPERIAL", "INNOVATIVE", "INTEGRATED", "JADE", "JEWEL", "MAGIC", "MAJESTIC", "MAJESTY", "MAPLE", "MIDTOWN",
  "MILLENIUM", "MILLENNIUM", "MONARCH", "MOUNTAIN", "NEXUS", "OLIVE", "ONYX", "ORCHID", "ORIENT", "OZONE", "PALACE", "PARADIGM", "PENINSULA",
  "PENTAGON", "PHOENIX", "PRECIOUS", "PRESTIGE", "PRINCE", "PRISTINE", "RADIANCE", "REGENCY", "ROYALE", "SAPPHIRE", "SATELLITE", "SIERRA", "SIGMA",
  "SOLITAIRE", "SPLENDOR", "SPLENDOUR", "STERLING", "SUNSHINE", "TRINITY", "UNIVERSAL", "URBAN", "VILLA", "VISTA", "VIVA", "WINDSOR", "UNICORN",
  "VENUS", "NEPTUNE", "ATLANTA", "ATLANTIC", "AVALON", "ASCENT", "ASPIRE", "ALLIANCE", "ALPINE", "ACCORD", "ADVENT", "AURA", "AURUM", "AXIOM", "BALI",
  "CASA", "EPITOME", "FAIRMONT", "FOREFRONT", "GOODWILL", "KEYSTONE", "MAYFAIR", "MERAKI", "MIRADOR", "TIARA", "VERSATILE", "WELLWISHER",
  "EVERSHINE", "SAFFRON", "INSPIRA", "BOMBAY", "DOTOM", "ANTHURIUM", "AURUS", "AVANT", "AVENTUS", "ASHFORD", "SHELTON", "PARDIS", "VIDA",
  "PALKHI", "PASHMINA", "PRINCECARE", "QUALCON", "TRUEARTH", "VIHANG", "DYNAMIX", "ELLORA", "AMORE", "OLYMPEO", "NOTAN", "MANDOR", "NIDHAAN",
  "NIRVANA", "NIRVAANA", "NIRMAL", "SUKOON", "SUNCITY", "SAFAL", "SAMRIDDHI", "SANKALP", "SANSKRUTI", "SARVODAYA", "SAHAKAR", "EKTA", "BHOOMI", "BHUMI",
  "AKSHAR", "AMRUT", "ANTARIKSH", "ASHIRWAD", "COMFORT", "VASUNDHARA", "VATSALA", "VAASTU", "PRATHAM", "PRUTHVI", "PURVA", "SPENTA",
  // common surnames
  "SHAH", "PATEL", "MEHTA", "DESAI", "THAKUR", "GOYAL", "MITTAL", "AGARWAL", "AGGARWAL", "KABRA", "JANGID", "GALA", "GAMI", "LAKHANI", "PAREKH",
  "SANGHVI", "SURANA", "NAHAR", "SETHIA", "OSTWAL", "HIRANI", "KAKAD", "MOHITE", "NATHANI", "NARANG", "PANVELKAR", "THANEKAR", "VASWANI",
  "PARANJAPE", "PODDAR", "RUPAREL", "DAMJI", "DHANRAJ", "LASHKARIA", "PATIL", "JOSHI", "KADAM", "PAWAR", "JAIN", "GUPTA", "SINGH", "SHARMA",
  // more given names
  "ABHISHEK", "AKSHAY", "AMAR", "ARMAAN", "CHIRAG", "HARSH", "JAYANT", "KAVITA", "KAVYA", "KOMAL", "KUSH", "MANAS", "MAYUR", "MILAN", "MUNISH",
  "NAMAN", "NEEL", "PARTH", "POONAM", "PRITI", "PRIYANKA", "RACHANA", "RADHA", "RAGHAV", "RASHMI", "RANBIR", "ROHAN", "SAROJ", "SANDHYA", "SHARDA",
  "SHEETAL", "SIDDHARTH", "SOHAM", "SURAJ", "SURYA", "SWAROOP", "TANIA", "VARUN", "VEENA", "VEER", "YASHVI", "SADHANA", "SHANTA", "SHANTI", "DIPTI",
  "JYOTI", "KAMLA", "VAIBHAV", "VRAJ", "VIRA", "VEDA", "YAMUNA", "KAVERI", "TRIVENI", "AAYUSH", "ATHARV", "ATHARVA", "BHAVYA", "CHETNA", "DHRITI",
  "PRATHAMESH", "RISHABRAJ", "SHRIPAL", "SWAYAM", "TRILOK", "RAJHANS", "RAJLAXMI", "RAJSHREE", "ADITYARAJ", "BHUMIRAJ", "GIRIRAJ", "RATTAN",
  // more deity / devotional words
  "CHAMUNDA", "MAHADEV", "MATESHWARI", "SAINATH", "SWAMI", "SWAMINARAYAN", "VISHNU", "VAKRATUNDA", "VIGHNAHARTA", "VENKATESHA", "SIDHIVINAYAK",
  "KAMDHENU", "MADHAV", "GOVIND", "RUDRA", "GURUKRIPA", "SHIVSAI", "SHIVOHAM", "SHIVESH", "KRIPA", "KUBER", "BHAVESHWAR", "CHINTAMANI", "SALASAR",
  "SABARI", "MUNISUVRAT", "LABDHI", "NAMO", "PARSHWA", "KATEELESHWARI", "MAHAAVIR", "BHAIRAAV", "ADIYOGI", "ANJANI", "ARHAM", "VALLABH", "VARDHAMAN",
  "VARDHMAN", "VISHWA", "SAMBHAV", "SAKHA", "KASTURI", "DARSHAN", "PARIJAT", "PARIJAS", "PARINEE", "MORYA", "MORAYA", "AADITYA", "CHANDRA",
  // common given names (proprietors and family firms named after a person)
  "RAJ", "RAJESH", "VIJAY", "SANJAY", "MAHESH", "MANOJ", "PRAKASH", "SURESH", "RAMESH", "ANIL", "SUNIL", "DINESH", "SANTOSH", "SACHIN", "YOGESH",
  "MUKESH", "MAHENDRA", "DEEPAK", "PRASHANT", "VIKAS", "ANANT", "ADITYA", "YASH", "AMIT", "SUMIT", "ROHIT", "RAHUL", "NITIN", "ASHOK", "ARUN",
  "KIRAN", "SATISH", "GANESH", "NARESH", "HARISH", "GIRISH", "JAYESH", "KAMLESH", "PARESH", "HITESH", "NILESH", "KETAN", "VIPUL", "PANKAJ", "PRAVIN",
  "PRAVEEN", "SHAILESH", "BHARAT", "KISHOR", "KISHORE", "DILIP", "VINOD", "ANAND", "ASHISH", "NIKHIL", "SAMEER", "SAMIR", "MOHAN", "SHYAM", "GOPAL",
]);

const LEGAL_TAIL = new Set(["PRIVATE", "LIMITED", "LLP", "COMPANY"]);

/** Uppercase A–Z/0–9 words of a project or promoter name. */
const words = (s: string) => s.toUpperCase().replace(/&/g, " AND ").split(/[^A-Z0-9]+/).filter(Boolean);

/** First word of a normalised promoter name (after M/S, THE and legal-suffix handling). */
export function promoterFirstToken(legalName: string): string | null {
  const w = normalisePromoterName(legalName).name.split(" ").filter((t) => t && !LEGAL_TAIL.has(t));
  return w[0] ?? null;
}

/** A first word can name a brand: ≥ 4 characters, has letters, not a stop word. */
export function isDistinctiveToken(t: string | null | undefined): t is string {
  return !!t && t.length >= 4 && /[A-Z]/.test(t) && !/^\d+$/.test(t) && !BRAND_STOP.has(t);
}

/** Company or LLP (registered entities). Firms and proprietors are never seeded automatically. */
export function isRegisteredEntity(legalName: string): boolean {
  const t = inferPromoterType(normalisePromoterName(legalName).name);
  return t === "company" || t === "llp";
}

export type BrandPromoter = { id: number; legalName: string; groupId: number | null; brandGroupId: number | null };
export type BrandProject = { developerId: number; name: string };
export type BrandDirector = { developerId: number; din: string };

export type SuggestionMember = { developerId: number; legalName: string; reason: string; clear: boolean };
export type BrandSuggestion = {
  /** Stable id: `<kind>:<token or din>`. */
  id: string;
  kind: "name_token" | "project_brand" | "shared_director";
  token: string;
  /** Proposed brand display name, e.g. "Marathon". */
  brandName: string;
  members: SuggestionMember[];
  /** Human-readable evidence for the whole suggestion. */
  evidence: string;
};

const title = (t: string) => t.charAt(0) + t.slice(1).toLowerCase();

/**
 * Build suggestions. A member is `clear` (safe to seed) when:
 *   name_token:    the token is distinctive AND ≥ 2 registered entities (company/LLP) start with it AND the member is
 *                  a registered entity AND at least one project of those entities is named with the token;
 *   project_brand: the token is distinctive, a registered entity whose name starts with the token exists, and
 *                  at least half (and ≥ 1) of this promoter's projects start with the token.
 * Promoters already in that brand's group are left out; suggestions with < 2 promoters overall are dropped.
 */
export function suggestBrands(promoters: BrandPromoter[], projects: BrandProject[], directors: BrandDirector[] = []): BrandSuggestion[] {
  const byId = new Map(promoters.map((p) => [p.id, p]));
  const tokenOf = new Map<number, string | null>();
  for (const p of promoters) tokenOf.set(p.id, promoterFirstToken(p.legalName));

  // Projects per promoter, and how many start with each first word.
  const projTotal = new Map<number, number>();
  const projFirst = new Map<number, Map<string, number>>();
  for (const pr of projects) {
    projTotal.set(pr.developerId, (projTotal.get(pr.developerId) ?? 0) + 1);
    const f = words(pr.name)[0];
    if (!f) continue;
    const m = projFirst.get(pr.developerId) ?? new Map<string, number>();
    m.set(f, (m.get(f) ?? 0) + 1);
    projFirst.set(pr.developerId, m);
  }
  const usesBrand = (devId: number, token: string) => projFirst.get(devId)?.get(token) ?? 0;

  // Promoters by distinctive first token.
  const byToken = new Map<string, BrandPromoter[]>();
  for (const p of promoters) {
    const t = tokenOf.get(p.id);
    if (!isDistinctiveToken(t)) continue;
    const list = byToken.get(t) ?? [];
    list.push(p);
    byToken.set(t, list);
  }

  const out: BrandSuggestion[] = [];
  const brandGroupOf = (list: BrandPromoter[]) => {
    // The brand group the named promoters already share (if any): members of it need no suggestion.
    const ids = list.map((p) => p.brandGroupId).filter((x): x is number => x != null);
    return ids.length ? ids.sort((a, b) => a - b)[0] : null;
  };

  for (const [token, list] of byToken) {
    const registered = list.filter((p) => isRegisteredEntity(p.legalName));
    // Brand use in marketing: registered entities named with the token that also name projects with it.
    const brandUsers = registered.filter((p) => usesBrand(p.id, token) > 0).length;
    const brandInProjects = brandUsers > 0;
    // Promoters (named or not) that market at least 2 projects under the token: a brand, not a one-off project name.
    let strongUsers = 0;
    for (const firsts of projFirst.values()) if ((firsts.get(token) ?? 0) >= 2) strongUsers++;
    const existing = brandGroupOf(list);
    const nameMembers: SuggestionMember[] = list
      .filter((p) => existing == null || p.brandGroupId !== existing)
      .map((p) => {
        const reg = isRegisteredEntity(p.legalName);
        const clear = reg && registered.length >= 2 && brandUsers >= 2;
        return {
          developerId: p.id, legalName: p.legalName, clear,
          reason: `name starts with "${token}"${reg ? "" : " (firm, not a company/LLP)"}`,
        };
      });
    if (nameMembers.length && list.length >= 2) {
      out.push({
        id: `name_token:${token}`, kind: "name_token", token, brandName: title(token), members: nameMembers,
        evidence: `${list.length} promoter names start with "${token}"${brandInProjects ? `; projects are marketed as "${title(token)} …"` : ""}`,
      });
    }

    // SPVs whose projects carry the brand although their own name does not.
    if (!registered.length) continue;
    const spv: SuggestionMember[] = [];
    for (const [devId, firsts] of projFirst) {
      const n = firsts.get(token) ?? 0;
      if (!n || tokenOf.get(devId) === token) continue;
      const p = byId.get(devId);
      // Already linked to a brand (this one or another): not re-suggested here.
      if (!p || p.brandGroupId != null) continue;
      const total = projTotal.get(devId) ?? n;
      spv.push({
        developerId: devId, legalName: p.legalName, clear: n >= 2 && n * 2 >= total && (brandUsers >= 2 || strongUsers >= 2) && isRegisteredEntity(p.legalName),
        reason: `${n} of ${total} project${total === 1 ? "" : "s"} named "${title(token)} …"`,
      });
    }
    if (spv.length) {
      out.push({
        id: `project_brand:${token}`, kind: "project_brand", token, brandName: title(token), members: spv.sort((a, b) => a.developerId - b.developerId),
        evidence: `projects named "${title(token)} …" registered by promoters without the brand in their name; brand promoter(s): ${registered.slice(0, 3).map((p) => p.legalName).join("; ")}`,
      });
    }
  }

  // Shared directors (only when the registry tables are populated).
  const byDin = new Map<string, Set<number>>();
  for (const d of directors) {
    const s = byDin.get(d.din) ?? new Set<number>();
    s.add(d.developerId);
    byDin.set(d.din, s);
  }
  for (const [din, ids] of byDin) {
    if (ids.size < 2) continue;
    const list = [...ids].map((id) => byId.get(id)).filter((p): p is BrandPromoter => !!p);
    const groups = new Set(list.map((p) => p.brandGroupId ?? `x${p.id}`));
    if (groups.size < 2) continue;
    const tok = list.map((p) => tokenOf.get(p.id)).find(isDistinctiveToken) ?? list[0]?.legalName.split(" ")[0]?.toUpperCase() ?? din;
    out.push({
      id: `shared_director:${din}`, kind: "shared_director", token: tok, brandName: title(tok),
      members: list.map((p) => ({ developerId: p.id, legalName: p.legalName, clear: false, reason: `director DIN ${din}` })),
      evidence: `${list.length} promoters share director DIN ${din}`,
    });
  }

  return out.sort((a, b) => b.members.length - a.members.length || a.id.localeCompare(b.id));
}

/** Members to link automatically (owner-approved seed): every `clear` member of every suggestion. */
export function seedPlan(suggestions: BrandSuggestion[]): Array<{ token: string; brandName: string; developerId: number; legalName: string; evidence: string }> {
  const seen = new Set<number>();
  const plan: Array<{ token: string; brandName: string; developerId: number; legalName: string; evidence: string }> = [];
  // name_token first, so a promoter named after a brand joins that brand before any project-name signal.
  const ordered = [...suggestions].sort((a, b) => (a.kind === "name_token" ? 0 : 1) - (b.kind === "name_token" ? 0 : 1));
  for (const s of ordered) {
    for (const m of s.members) {
      if (!m.clear || seen.has(m.developerId)) continue;
      seen.add(m.developerId);
      plan.push({ token: s.token, brandName: s.brandName, developerId: m.developerId, legalName: m.legalName, evidence: `${m.reason}; ${s.evidence}` });
    }
  }
  return plan;
}
