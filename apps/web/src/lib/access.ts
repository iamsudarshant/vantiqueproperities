import "server-only";
import type { ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { hasRole, type Role, type SessionUser } from "./auth";
import { pool, query } from "./db";
import { isAreaPin } from "./area-pin";

/**
 * Access policy for the project page (single policy module; docs/PRODUCTION_READY_PLAN.md F1, F2, F11).
 *
 *  - Staff (agent and above) always see the whole dossier.
 *  - Public visitors (anonymous and signed-in buyers) see what the resolved public-access policy marks public:
 *    per-project override > global rule > registry default. Defaults reproduce the F1 lock: header, overview, key
 *    facts without address/location and the MahaRERA registration card are public; every other module is locked.
 *  - Items with `lockable: false` are fixed at their default whatever the stored rules say.
 *
 * Enforcement is server-side: projects/[slug]/page.tsx fetches and renders only what this module marks public, and
 * every other surface with project data redacts its cards with the same keys (see "list surfaces" below).
 */

/* ------------------------------------------------------------------ roles, landing page, return-to */

/** Staff (agent, editor, admin) see every module; the public sees what getPublicAccess() allows. */
export function canSeeFullDossier(user: SessionUser | null): boolean {
  return hasRole(user, "agent");
}

/** Landing page after sign-in: staff go to the admin area (agents get their dashboard there), buyers to /account. */
export function homeForRole(role: Role): "/admin" | "/account" {
  return role === "agent" || role === "editor" || role === "admin" ? "/admin" : "/account";
}

/**
 * A safe same-origin return-to path, or null. Accepts only "/path[?query][#hash]": never "//host", "/\host", a scheme,
 * a backslash, control characters (raw or percent-encoded, e.g. %0d%0a) or a path back into /login.
 */
export function safeNext(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s || s.length > 512) return null;
  if (!s.startsWith("/") || s.startsWith("//")) return null;
  if (s.includes("\\")) return null;
  if (/[\u0000-\u001f\u007f]/.test(s)) return null;
  // Percent-encoded control characters, slashes and backslashes (%0d%0a header injection, /%2F%2Fevil.com, /%5Cevil).
  if (/%(?:[01][0-9a-f]|7f|2f|5c)/i.test(s)) return null;
  let url: URL;
  try {
    url = new URL(s, "http://vp.invalid");
  } catch {
    return null;
  }
  if (url.origin !== "http://vp.invalid") return null;
  const out = `${url.pathname}${url.search}${url.hash}`;
  if (!out.startsWith("/") || out.startsWith("//")) return null;
  if (url.pathname === "/login" || url.pathname.startsWith("/login/")) return null;
  return out;
}

/* ------------------------------------------------------------------ registry */

export type AccessItem = {
  key: string;
  kind: "section" | "field";
  /** The section a field belongs to (fields only; cross-cutting team-only items have none). */
  section?: string;
  label: string;
  /** Short note for the admin UI: where the item shows on the project page. */
  hint?: string;
  defaultPublic: boolean;
  /** false: fixed at `defaultPublic` (the admin UI shows it as fixed; stored rules are ignored). */
  lockable: boolean;
  /** Unlocking asks for confirmation in the admin UI. */
  sensitive?: boolean;
};

/**
 * Every section and field of the project page the policy governs, in page order. A field key governs that value
 * everywhere it appears on the page (hero, key facts, registration table, overview module, FAQ, JSON-LD, metadata).
 * A locked section hides its whole card, whatever its fields say.
 */
export const PUBLIC_ACCESS_REGISTRY = [
  { key: "header", kind: "section", label: "Project header", hint: "Name, status, developer, builders and MahaRERA numbers", defaultPublic: true, lockable: false },
  { key: "header.address", kind: "field", section: "header", label: "Street address under the name", hint: "Public visitors see the taluka and district instead", defaultPublic: false, lockable: true },

  { key: "overview", kind: "section", label: "01 Overview", hint: "Registration summary, media and the cards below", defaultPublic: true, lockable: true },
  { key: "overview.media", kind: "field", section: "overview", label: "Photos, floor plans and videos", defaultPublic: true, lockable: true },
  { key: "overview.brochures", kind: "field", section: "overview", label: "Brochure PDFs", defaultPublic: true, lockable: true, sensitive: true },
  { key: "overview.riskBand", kind: "field", section: "overview", label: "Overall risk band", defaultPublic: false, lockable: true, sensitive: true },
  { key: "overview.coverage", kind: "field", section: "overview", label: "Data coverage", defaultPublic: false, lockable: true },

  { key: "facts", kind: "section", label: "Key facts", hint: "The key-facts card in the overview. Locking it also drops the address and coordinates from structured data; type, completion, units and price in the hero and structured data follow their own field settings", defaultPublic: true, lockable: true },
  { key: "facts.type", kind: "field", section: "facts", label: "Project type", hint: "Hero, key facts, overview", defaultPublic: true, lockable: true },
  { key: "facts.completion", kind: "field", section: "facts", label: "Completion dates", hint: "Original and current completion: hero, key facts, registration table, overview, FAQ", defaultPublic: true, lockable: true },
  { key: "facts.units", kind: "field", section: "facts", label: "Unit count", hint: "Hero, key facts, registration table, overview", defaultPublic: true, lockable: true },
  { key: "facts.price", kind: "field", section: "facts", label: "Price", hint: "Hero and key facts", defaultPublic: true, lockable: true },
  { key: "facts.address", kind: "field", section: "facts", label: "Address", hint: "Key facts and the street address / postcode in structured data", defaultPublic: false, lockable: true, sensitive: true },
  { key: "facts.location", kind: "field", section: "facts", label: "Location (coordinates)", hint: "Key facts, approximate-location label and coordinates in structured data", defaultPublic: false, lockable: true, sensitive: true },
  { key: "facts.dataNotes", kind: "field", section: "facts", label: "Data notes", hint: "Quality notes on the registry record", defaultPublic: true, lockable: true },

  { key: "registration", kind: "section", label: "MahaRERA registration", hint: "Registration table and its change history", defaultPublic: true, lockable: true },
  { key: "registration.promoter", kind: "field", section: "registration", label: "Promoter", hint: "Registration table and overview", defaultPublic: true, lockable: true },
  { key: "registration.dates", kind: "field", section: "registration", label: "Registration date", hint: "Registration table, overview and FAQ", defaultPublic: true, lockable: true },
  { key: "registration.history", kind: "field", section: "registration", label: "Registry change history", hint: "Entries for locked fields stay hidden", defaultPublic: true, lockable: true },

  { key: "m-land", kind: "section", label: "02 Land & ownership", defaultPublic: false, lockable: true },
  { key: "m-address", kind: "section", label: "03 Address & map", hint: "Full address, coordinates and the map", defaultPublic: false, lockable: true, sensitive: true },
  { key: "m-promoter", kind: "section", label: "04 Promoter & directors", hint: "Includes director names and DINs", defaultPublic: false, lockable: true, sensitive: true },
  { key: "m-building", kind: "section", label: "05 Building & construction", defaultPublic: false, lockable: true },
  { key: "m-units", kind: "section", label: "06 Apartments & units", defaultPublic: false, lockable: true },
  { key: "m-parking", kind: "section", label: "07 Parking", defaultPublic: false, lockable: true },
  { key: "m-complaints", kind: "section", label: "08 Complaints & orders", hint: "Reviewed complaints only", defaultPublic: false, lockable: true, sensitive: true },
  { key: "m-appeals", kind: "section", label: "09 Appeals & tribunal", hint: "Reviewed appeals only", defaultPublic: false, lockable: true, sensitive: true },
  { key: "m-legal", kind: "section", label: "10 Legal & court records", hint: "Reviewed cases only", defaultPublic: false, lockable: true, sensitive: true },
  { key: "m-insolvency", kind: "section", label: "11 Insolvency & financial", defaultPublic: false, lockable: true, sensitive: true },
  { key: "m-location", kind: "section", label: "12 Location intelligence", hint: "Location candidates and nearby infrastructure", defaultPublic: false, lockable: true, sensitive: true },
  { key: "m-risk", kind: "section", label: "13 Risk assessment", hint: "Public view: bands, scores and cited findings", defaultPublic: false, lockable: true, sensitive: true },
  { key: "m-buyer", kind: "section", label: "14 Buyer due diligence", defaultPublic: false, lockable: true },
  { key: "m-final", kind: "section", label: "15 Final recommendation", hint: "The verdict, its reasons and ranked risks", defaultPublic: false, lockable: true, sensitive: true },
  { key: "m-sources", kind: "section", label: "16 Sources & audit", hint: "Provenance, conflicts, change history and research findings", defaultPublic: false, lockable: true, sensitive: true },

  // List surfaces (owner decision 2026-11-24): project cards on the map, lists, area / developer / builder pages,
  // compare, search suggestions, the account page and the assistant follow the field keys above (type, completion,
  // units, price, address, location, media, m-units ...). Only the site-wide map pins need their own key.
  { key: "lists", kind: "section", label: "Maps, lists and search", hint: "Project cards everywhere outside the project page follow the field settings above; pins are governed here", defaultPublic: true, lockable: false },
  { key: "lists.mapPins", kind: "field", section: "lists", label: "Map pins and card coordinates", hint: "Pins on the explore map and small maps, and coordinates on project cards (public by owner decision). Locking hides them, and the map-area filter, from public visitors", defaultPublic: true, lockable: true, sensitive: true },

  { key: "fixed.pendingReview", kind: "field", label: "Complaints, cases and findings pending review", hint: "Never public until reviewed", defaultPublic: false, lockable: false },
  { key: "fixed.manualReview", kind: "field", label: "Manual-review list", hint: "Buyer due diligence, team only", defaultPublic: false, lockable: false },
  { key: "fixed.reviewStates", kind: "field", label: "Internal review states and signal scores", defaultPublic: false, lockable: false },
  { key: "fixed.fileLinks", kind: "field", label: "Links to source files and assessment records", hint: "/api/admin/dd/files and /admin/source-files", defaultPublic: false, lockable: false },
] as const satisfies readonly AccessItem[];

export type AccessKey = (typeof PUBLIC_ACCESS_REGISTRY)[number]["key"];
/** Resolved policy: true = the item is shown to this viewer. */
export type PublicAccess = Readonly<Record<AccessKey, boolean>>;

const BY_KEY: ReadonlyMap<string, AccessItem> = new Map(PUBLIC_ACCESS_REGISTRY.map((i) => [i.key, i as AccessItem]));
export const accessItem = (key: string): AccessItem | undefined => BY_KEY.get(key);
export const isAccessKey = (key: unknown): key is AccessKey => typeof key === "string" && BY_KEY.has(key);

/** Sections public by default (contract C1): the overview module plus the header, key facts and registration card in it. */
export const PUBLIC_DOSSIER_MODULES: readonly string[] = ["overview"];

/** Everything visible (staff). */
export function fullAccess(): PublicAccess {
  return Object.fromEntries(PUBLIC_ACCESS_REGISTRY.map((i) => [i.key, true])) as PublicAccess;
}

/** Registry defaults (no stored rules). */
export function defaultAccess(): PublicAccess {
  return resolvePublicAccess(new Map(), new Map());
}

/** Pure resolution: per-project override > global rule > registry default; non-lockable items are always their default. */
export function resolvePublicAccess(global: ReadonlyMap<string, boolean>, project: ReadonlyMap<string, boolean>): PublicAccess {
  const out: Record<string, boolean> = {};
  for (const i of PUBLIC_ACCESS_REGISTRY as readonly AccessItem[]) {
    out[i.key] = !i.lockable ? i.defaultPublic : project.has(i.key) ? project.get(i.key)! : global.has(i.key) ? global.get(i.key)! : i.defaultPublic;
  }
  return out as PublicAccess;
}

/** A field inside a section is shown only when both the field and its section are visible. */
export function fieldVisible(access: PublicAccess, key: AccessKey): boolean {
  const item = BY_KEY.get(key);
  return !!access[key] && (!item?.section || !!access[item.section as AccessKey]);
}

/** Which policy key governs a registry change-history entry (registration_status_history.field). */
export function historyFieldKey(field: string): AccessKey | null {
  const f = field.toLowerCase();
  if (f.includes("completion")) return "facts.completion";
  if (f.includes("unit")) return "facts.units";
  if (f.includes("promoter") || f.includes("developer")) return "registration.promoter";
  if (f.includes("registration_date")) return "registration.dates";
  if (/address|pincode|street|locality|village|lat|lng|longitude|latitude/.test(f)) return "facts.address";
  if (f.includes("type")) return "facts.type";
  return null;
}

/* ------------------------------------------------------------------ stored rules + cache */

const TTL_MS = 60_000;
type Rules = { global: Map<string, boolean>; byProject: Map<number, Map<string, boolean>> };
/**
 * Kept on globalThis, not in a module variable: Next bundles route handlers, pages and server actions separately, so a
 * module-level cache would exist once per bundle and a save (server action) would not clear the copy the JSON APIs use.
 */
declare global {
  var __vpPublicAccessRules: { cached: { at: number; rules: Rules } | null; gen: number } | undefined;
}
function ruleCache() {
  globalThis.__vpPublicAccessRules ??= { cached: null, gen: 0 };
  return globalThis.__vpPublicAccessRules;
}

/** Drops the in-memory rule cache (called after every save in this process; other processes refresh within 60 s). */
export function invalidatePublicAccessCache(): void {
  const c = ruleCache();
  c.cached = null;
  c.gen++;
}

async function loadRules(): Promise<Rules> {
  const c = ruleCache();
  if (c.cached && Date.now() - c.cached.at < TTL_MS) return c.cached.rules;
  const gen = c.gen;
  const rows = await query<{ project_id: number | null; target_key: string; is_public: number }>(
    "SELECT project_id, target_key, is_public FROM public_access_rules WHERE is_public IS NOT NULL",
  );
  const rules: Rules = { global: new Map(), byProject: new Map() };
  for (const r of rows) {
    if (!BY_KEY.has(r.target_key)) continue;
    const v = Number(r.is_public) === 1;
    if (r.project_id == null) rules.global.set(r.target_key, v);
    else {
      const pid = Number(r.project_id);
      const m = rules.byProject.get(pid) ?? new Map<string, boolean>();
      m.set(r.target_key, v);
      rules.byProject.set(pid, m);
    }
  }
  // A save during this read must not be overwritten by the older rows.
  if (c.gen === gen) c.cached = { at: Date.now(), rules };
  return rules;
}

/**
 * The resolved public policy for one project. Never throws: if the rules cannot be read (e.g. the table is missing
 * before migration 034), the registry defaults apply, which keep the F1 lock.
 */
export async function getPublicAccess(projectId: number): Promise<PublicAccess> {
  try {
    const rules = await loadRules();
    return resolvePublicAccess(rules.global, rules.byProject.get(projectId) ?? new Map());
  } catch {
    return defaultAccess();
  }
}

/** The access for this viewer: everything for staff, the resolved public policy otherwise. */
export async function accessFor(user: SessionUser | null, projectId: number): Promise<PublicAccess> {
  return canSeeFullDossier(user) ? fullAccess() : getPublicAccess(projectId);
}

/* ------------------------------------------------------------------ list surfaces (owner decision 2026-11-24) */

/**
 * Every surface outside the project page that shows project data (explore list + map, /projects, area, developer and
 * builder pages, /compare, search suggestions, /account, the assistant and their JSON APIs) uses the SAME registry
 * keys as the project page, resolved per project (override > global > default), and redacts server-side before
 * anything is serialised. The mapping below is the only place a card value is tied to a key:
 *
 *   type -> facts.type · completion (and the original-completion delay) -> facts.completion · units -> facts.units
 *   price (min/max/confidence/basis/label/date) -> facts.price · one-line street address + PIN code -> header.address
 *   (public sees taluka/district, as in the hero) · location accuracy / "approximate" -> facts.location
 *   pin and card coordinates -> lists.mapPins · card photo -> overview.media (with its section)
 *   configurations -> m-units · registration dates -> registration.dates · nearby infrastructure -> m-location
 *
 * Name, slug, status, developer, MahaRERA IDs, taluka/district and the location status are the project header
 * (fixed public).
 */

/**
 * Deepest page a public visitor may open on ANY paginated project list (24 per page: the first 1,200 results of a
 * query): /api/projects, /projects, /areas/..., /developers/..., /builders/... (owner decision 2026-11-24: customers
 * must never be able to walk the whole data set). Staff: unlimited. Splitting a query by filters to get past it is
 * bounded by the per-visitor card budget (lib/security/card-budget.ts).
 */
export const PUBLIC_API_MAX_PAGE = 50;
export const PUBLIC_MAX_PAGE = PUBLIC_API_MAX_PAGE;
/** Full-card features /api/projects/map returns per request, whatever bbox/view is sent: public visitors / staff. */
export const PUBLIC_MAP_FULL_CAP = 100;
export const STAFF_MAP_FULL_CAP = 1000;
/**
 * Slim pins (name, developer, status, coordinates: header + lists.mapPins, public by owner decision) per public
 * request. Owner request 2026-12-26: the main map loads every located project once (the whole MMR, about 5,000
 * pins), and the browser keeps them (Explorer: Cache Storage + ETag), so no viewport is needed. This replaces the
 * 2026-11-24 limit of 1,000 pins per viewport. Pins carry header fields only; cards stay capped (PUBLIC_MAP_FULL_CAP).
 */
export const PUBLIC_MAP_SLIM_CAP = 50000;

/** Is `page` beyond what this viewer may open? (public visitors only) */
export function publicPageCapped(r: Pick<AccessResolver, "staff">, page: number): boolean {
  return !r.staff && page > PUBLIC_MAX_PAGE;
}

/** Total pages to offer in pagination: the real count for staff, at most PUBLIC_MAX_PAGE for public visitors. */
export function visiblePages(r: Pick<AccessResolver, "staff">, totalPages: number): number {
  return r.staff ? totalPages : Math.min(totalPages, PUBLIC_MAX_PAGE);
}

export type AccessResolver = {
  /** Agent and above: nothing is redacted. */
  readonly staff: boolean;
  /** The global policy (used for filters, sorts and aggregates that are not about one project). */
  readonly global: PublicAccess;
  /** The resolved policy of one project (its overrides included). */
  of(projectId: number): PublicAccess;
  /** Projects with per-project overrides and their resolved policy (public resolvers only; used by publicFilters). */
  overridden?(): Iterable<readonly [number, PublicAccess]>;
};

/**
 * One policy lookup for a whole list: staff see everything; everyone else gets per-project resolution from a single
 * (cached) read of the rules. Never throws: unreadable rules fall back to the registry defaults.
 */
export async function accessResolver(user: SessionUser | null): Promise<AccessResolver> {
  if (canSeeFullDossier(user)) {
    const all = fullAccess();
    return { staff: true, global: all, of: () => all };
  }
  let rules: Rules | null = null;
  try {
    rules = await loadRules();
  } catch {
    rules = null;
  }
  return resolverFromRules(rules);
}

/** Pure part of accessResolver (unit-tested). */
export function resolverFromRules(rules: { global: ReadonlyMap<string, boolean>; byProject: ReadonlyMap<number, ReadonlyMap<string, boolean>> } | null): AccessResolver {
  const global = rules ? resolvePublicAccess(rules.global, new Map()) : defaultAccess();
  const memo = new Map<number, PublicAccess>();
  return {
    staff: false,
    global,
    of(projectId: number) {
      const own = rules?.byProject.get(projectId);
      if (!rules || !own || own.size === 0) return global;
      let v = memo.get(projectId);
      if (!v) {
        v = resolvePublicAccess(rules.global, own);
        memo.set(projectId, v);
      }
      return v;
    },
    *overridden() {
      if (!rules) return;
      for (const [pid, own] of rules.byProject) if (own.size) yield [pid, this.of(pid)] as const;
    },
  };
}

/** Which card values a viewer with this policy may receive (see the mapping above). */
export type CardFields = {
  type: boolean; completion: boolean; units: boolean; price: boolean; address: boolean; accuracy: boolean;
  pin: boolean; media: boolean; configurations: boolean; registrationDates: boolean; nearby: boolean;
};

export function cardFields(a: PublicAccess): CardFields {
  return {
    type: a["facts.type"],
    completion: a["facts.completion"],
    units: a["facts.units"],
    price: a["facts.price"],
    address: a["header.address"],
    accuracy: a["facts.location"],
    pin: fieldVisible(a, "lists.mapPins"),
    media: fieldVisible(a, "overview.media"),
    configurations: a["m-units"],
    registrationDates: a["registration.dates"],
    nearby: a["m-location"],
  };
}

/** The ProjectCard values the policy governs (lib/projects ProjectCard, lib/developer-directory cards). */
export type CardLike = {
  id: number; projectType: string | null; completion: string | null; totalUnits: number | null; priceMin: number | null; priceConfidence: string;
  address: string | null; pincode: string | null; lat: number | null; lng: number | null; accuracyM: number | null;
};

/**
 * A card as this policy allows it. Locked values become null (the card components already render null as
 * "unavailable"; a null address falls back to taluka/district) and the price confidence becomes 'unavailable'.
 */
export function redactCard<T extends CardLike>(c: T, a: PublicAccess): T {
  const f = cardFields(a);
  return {
    ...c,
    projectType: f.type ? c.projectType : null,
    completion: f.completion ? c.completion : null,
    totalUnits: f.units ? c.totalUnits : null,
    priceMin: f.price ? c.priceMin : null,
    priceConfidence: f.price ? c.priceConfidence : "unavailable",
    address: f.address ? c.address : null,
    pincode: f.address ? c.pincode : null,
    lat: f.pin ? c.lat : null,
    lng: f.pin ? c.lng : null,
    // An area pin is never shown as if it were exact: whoever sees the pin also gets its "approximate" label.
    accuracyM: f.accuracy || (f.pin && isAreaPin(c.accuracyM)) ? c.accuracyM : null,
  };
}

/** Cards for this viewer (staff: unchanged). */
export function redactCards<T extends CardLike>(cards: T[], r: AccessResolver): T[] {
  return r.staff ? cards : cards.map((c) => redactCard(c, r.of(c.id)));
}

/** The map popup-card properties the policy governs (lib/projects MapFeatureCollection). */
export type MapPropsLike = {
  id: number; completion: string | null; units: number | null; ptype: string | null; addr: string | null; acc: number | null;
  priceMin: number | null; priceConf: string; priceMax: number | null; priceBasis: string | null; priceLabel: string | null; priceAsOf: string | null;
  img: string | null; imgW: number | null; imgH: number | null; imgCredit: string | null;
};

export function redactMapProps<T extends MapPropsLike>(p: T, a: PublicAccess): T {
  const f = cardFields(a);
  return {
    ...p,
    completion: f.completion ? p.completion : null,
    units: f.units ? p.units : null,
    ptype: f.type ? p.ptype : null,
    addr: f.address ? p.addr : null,
    acc: f.accuracy || (f.pin && isAreaPin(p.acc)) ? p.acc : null,
    ...(f.price ? {} : { priceMin: null, priceConf: "unavailable", priceMax: null, priceBasis: null, priceLabel: null, priceAsOf: null }),
    ...(f.media ? {} : { img: null, imgW: null, imgH: null, imgCredit: null }),
  };
}

type FeatureLike = { id: number; properties: { id: number } };

/**
 * Map features for this viewer: a project whose pin is locked is dropped (its coordinates never leave the server);
 * `redact` (full cards) also strips the locked card values. Staff: unchanged.
 */
export function redactFeatures<F extends FeatureLike>(features: F[], r: AccessResolver, redact?: (p: F["properties"], a: PublicAccess) => F["properties"]): F[] {
  if (r.staff) return features;
  return features.flatMap((ft) => {
    const a = r.of(Number(ft.id));
    if (!fieldVisible(a, "lists.mapPins")) return [];
    return [redact ? { ...ft, properties: redact(ft.properties, a) } : ft];
  });
}

/**
 * Projects whose OWN override locks a card value the global policy shows. Filters / sorts on that value must not
 * match them (lib/projects buildWhere excludes them from the predicate and sorts them as NULL), or a visitor could
 * binary-search the locked value of one project with minUnits, from/to, type or a map box.
 */
export type LockedIds = Partial<Record<"units" | "completion" | "type" | "registrationDates" | "pin" | "address", readonly number[]>>;

/** The list filters a policy can be probed with (lib/filters Filters). */
export type FilterLike = {
  minUnits: number | null; from: number | null; to: number | null; sort: string; bbox: unknown; view: unknown; page: number;
  type?: readonly string[]; locality?: string | null; village?: string | null; q?: string;
  lockedIds?: LockedIds;
  /** Text search limited to name, developer, taluka and district (no street address / PIN code columns). */
  publicSearch?: boolean;
};

/**
 * Filters and sorts on a locked value would let a visitor infer it (binary-search the unit count with minUnits, the
 * completion with from/to, pins with a map box, the PIN code with the locality filter). For public visitors:
 *  - under the GLOBAL policy a filter / sort on a locked value is dropped: units (minUnits, units_desc), completion
 *    (from/to, completion sorts), registration dates (registered_desc), type (type), pins (bbox/view) and the
 *    street address + PIN code under header.address (locality = PIN code, village; and the text search is limited
 *    to name / developer / taluka / district: `publicSearch`);
 *  - projects whose own override locks a value that is public globally are listed in `lockedIds`, so that filter
 *    never matches them and that sort treats their value as unknown.
 */
export function publicFilters<T extends FilterLike>(f: T, r: AccessResolver): T {
  if (r.staff) return f;
  const c = cardFields(r.global);
  const out: FilterLike = { ...f };
  if (!c.units) {
    out.minUnits = null;
    if (out.sort === "units_desc") out.sort = "relevance";
  }
  if (!c.completion) {
    out.from = null;
    out.to = null;
    if (out.sort === "completion_asc" || out.sort === "completion_desc") out.sort = "relevance";
  }
  if (!c.registrationDates && out.sort === "registered_desc") out.sort = "relevance";
  if (!c.type && out.type?.length) out.type = [];
  if (!c.pin) {
    out.bbox = null;
    out.view = null;
  }
  if (!c.address) {
    if (out.locality) out.locality = null;
    if (out.village) out.village = null;
    if (out.q) out.publicSearch = true;
  }
  // Per-project overrides that lock a value the global policy shows.
  const locked: Record<keyof LockedIds, number[]> = { units: [], completion: [], type: [], registrationDates: [], pin: [], address: [] };
  for (const [pid, a] of r.overridden?.() ?? []) {
    const p = cardFields(a);
    if (c.units && !p.units) locked.units.push(pid);
    if (c.completion && !p.completion) locked.completion.push(pid);
    if (c.type && !p.type) locked.type.push(pid);
    if (c.registrationDates && !p.registrationDates) locked.registrationDates.push(pid);
    if (c.pin && !p.pin) locked.pin.push(pid);
    if (c.address && !p.address) locked.address.push(pid);
  }
  const used = Object.entries(locked).filter(([, ids]) => ids.length);
  if (used.length) out.lockedIds = Object.fromEntries(used) as LockedIds;
  return out as T;
}

/**
 * What a text search may look at for this viewer (/projects index, lib/developer-directory searchProjectIds): the
 * street address / PIN code columns only when header.address is public, and never for projects whose own override
 * locks it. Staff: everything.
 */
export function searchScope(r: AccessResolver): { address: boolean; addressLockedIds: readonly number[] } {
  if (r.staff) return { address: true, addressLockedIds: [] };
  const probe: FilterLike = { minUnits: null, from: null, to: null, sort: "relevance", bbox: null, view: null, page: 1, q: "x" };
  const f = publicFilters(probe, r);
  return { address: !f.publicSearch, addressLockedIds: f.lockedIds?.address ?? [] };
}

/**
 * Values that are not about one project (an area's or developer's unit total, "known for" unit counts that add up
 * phases) follow the GLOBAL policy. A locked aggregate is shown as this label.
 */
export const listFields = (r: AccessResolver): CardFields => cardFields(r.global);
export const LOCKED_LABEL = "Locked";

/** Cache-Control for list/map JSON: staff responses must never land in a shared cache. */
export const listCacheControl = (r: AccessResolver, publicValue: string) => (r.staff ? "private, no-store" : publicValue);

/* ------------------------------------------------------------------ admin: read + write rules */

export type RuleRow = { projectId: number | null; key: AccessKey; isPublic: boolean; updatedAt: string | null; updatedBy: string | null };

/** Stored rules for the admin UI: global ones (projectId null) or one project's overrides. */
export async function listAccessRules(projectId: number | null): Promise<RuleRow[]> {
  const rows = await query<{ project_id: number | null; target_key: string; is_public: number; updated_at: string | null; who: string | null }>(
    `SELECT r.project_id, r.target_key, r.is_public, DATE_FORMAT(r.updated_at, '%Y-%m-%d %H:%i') updated_at, COALESCE(u.email, u.phone) who
       FROM public_access_rules r LEFT JOIN users u ON u.id = r.updated_by
      WHERE ${projectId == null ? "r.project_id IS NULL" : "r.project_id = ?"} AND r.is_public IS NOT NULL ORDER BY r.target_key`,
    projectId == null ? [] : [projectId],
  ).catch(() => []);
  return rows
    .filter((r) => isAccessKey(r.target_key))
    .map((r) => ({ projectId: r.project_id == null ? null : Number(r.project_id), key: r.target_key as AccessKey, isPublic: Number(r.is_public) === 1, updatedAt: r.updated_at, updatedBy: r.who }));
}

/** The global policy alone (what a project inherits when it has no override). */
export async function getGlobalAccess(): Promise<PublicAccess> {
  try {
    return resolvePublicAccess((await loadRules()).global, new Map());
  } catch {
    return defaultAccess();
  }
}

function assertLockable(key: string): AccessItem {
  const item = BY_KEY.get(key);
  if (!item) throw new Error("Unknown item.");
  if (!item.lockable) throw new Error("This item is fixed and cannot be changed.");
  return item;
}

/**
 * Sets one rule (global when projectId is null) and writes audit_log `access.rule.set` with before/after, in one
 * transaction. Returns false when nothing changed.
 */
export async function setAccessRule(actorId: number, projectId: number | null, key: string, isPublic: boolean): Promise<boolean> {
  assertLockable(key);
  const conn = await pool().getConnection();
  try {
    await conn.beginTransaction();
    if (projectId != null) {
      const [[p]] = await conn.query<RowDataPacket[]>("SELECT id FROM projects WHERE id = ?", [projectId]);
      if (!p) throw new Error("Unknown project.");
    }
    const [[before]] = await conn.query<RowDataPacket[]>(
      "SELECT is_public FROM public_access_rules WHERE scope_id = ? AND target_key = ? FOR UPDATE", [projectId ?? 0, key],
    );
    const prev = before && before.is_public != null ? Number(before.is_public) === 1 : null;
    if (prev === isPublic) {
      await conn.rollback();
      return false;
    }
    await conn.query<ResultSetHeader>(
      `INSERT INTO public_access_rules (project_id, target_key, is_public, updated_by) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE is_public = VALUES(is_public), updated_by = VALUES(updated_by) /*conflict: scope_id, target_key*/`,
      [projectId, key, isPublic ? 1 : 0, actorId],
    );
    await conn.query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, ?, ?, ?, ?)", [
      actorId, "access.rule.set", "public_access", `${projectId ?? "global"}:${key}`,
      JSON.stringify({ scope: projectId ?? "global", key, before: prev == null ? "inherit" : prev ? "public" : "locked", after: isPublic ? "public" : "locked" }),
    ]);
    await conn.commit();
    return true;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
    invalidatePublicAccessCache();
  }
}

/**
 * Clears one rule (back to the global rule for a project, or to the registry default for a global rule) and writes
 * audit_log `access.rule.reset`. Nothing is deleted: the row keeps is_public = NULL ("no rule").
 */
export async function resetAccessRule(actorId: number, projectId: number | null, key: string): Promise<boolean> {
  assertLockable(key);
  const conn = await pool().getConnection();
  try {
    await conn.beginTransaction();
    const [[before]] = await conn.query<RowDataPacket[]>(
      "SELECT id, is_public FROM public_access_rules WHERE scope_id = ? AND target_key = ? FOR UPDATE", [projectId ?? 0, key],
    );
    if (!before || before.is_public == null) {
      await conn.rollback();
      return false;
    }
    await conn.query("UPDATE public_access_rules SET is_public = NULL, updated_by = ? WHERE id = ?", [actorId, before.id]);
    await conn.query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, ?, ?, ?, ?)", [
      actorId, "access.rule.reset", "public_access", `${projectId ?? "global"}:${key}`,
      JSON.stringify({ scope: projectId ?? "global", key, before: Number(before.is_public) === 1 ? "public" : "locked", after: projectId == null ? "default" : "inherit" }),
    ]);
    await conn.commit();
    return true;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
    invalidatePublicAccessCache();
  }
}
