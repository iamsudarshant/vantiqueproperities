/**
 * Agent D (Corporate Registry): provider interface and the two providers.
 *
 * The MCA portal is CAPTCHA-gated (source_registry 'mca', access 'licensed_only'), so it is never fetched
 * directly. Data comes from:
 *   - a licensed aggregator API: disabled by default. Configured entirely through env and a JSON field
 *     mapping (docs/ENTITIES.md). No vendor API is assumed.
 *   - manual entry by an editor (admin/promoters), from a document they have seen.
 * Both return the same RegistryResult, which entities/store.ts writes with provenance, history and audit.
 *
 * Personal data (spec rule 9): only director name, DIN, designation and appointment/cessation dates are mapped.
 * Phone numbers, e-mails and home addresses are never read from a provider response.
 */
import { cleanId, identifierKind, isValidDin } from "./normalise";

export type RegistryDirector = { din: string; name: string; designation: string | null; appointedOn: string | null; ceasedOn: string | null };
export type RegistryCharge = { chargeId: string | null; lender: string | null; amount: number | null; createdOn: string | null; status: "open" | "satisfied" | "unknown" };

export type RegistryRecord = {
  cinOrLlpin: string | null;
  legalName: string | null;
  incorporationDate: string | null;
  roc: string | null;
  companyStatus: string | null;
  authorisedCapital: number | null;
  paidUpCapital: number | null;
  registeredAddress: string | null;
  lastAgmDate: string | null;
  directors: RegistryDirector[];
  charges: RegistryCharge[];
};

export type RegistryStatus = "done" | "partial" | "not_found" | "failed" | "blocked_captcha" | "blocked_auth";

export type Provenance = {
  source_name: string;
  source_url: string | null;
  fetched_at: string; // ISO 8601
  confidence: number; // 0–1
  extraction_method: "api" | "manual";
};

export type RegistryResult = {
  status: RegistryStatus;
  record: RegistryRecord | null;
  provenance: Provenance;
  errorCode: string | null;
  notes: string;
};

export type RegistryLookup = { developerId: number; legalName: string; cinOrLlpin?: string | null };

export interface RegistryProvider {
  readonly code: string;
  /** False when the provider cannot run (e.g. no licensed credentials). lookup() then returns blocked_auth. */
  enabled(): boolean;
  lookup(q: RegistryLookup): Promise<RegistryResult>;
}

export const emptyRecord = (): RegistryRecord => ({
  cinOrLlpin: null, legalName: null, incorporationDate: null, roc: null, companyStatus: null, authorisedCapital: null,
  paidUpCapital: null, registeredAddress: null, lastAgmDate: null, directors: [], charges: [],
});

/* ---------------------------------------------------------------------------
 * Value coercion.
 * ------------------------------------------------------------------------- */

/** YYYY-MM-DD from ISO, DD/MM/YYYY, DD-MM-YYYY or DD.MM.YYYY; null when unparseable or impossible. */
export function toIsoDate(v: unknown): string | null {
  if (v == null || v === "") return null;
  const s = String(v).trim();
  let y: number, m: number, d: number;
  let r = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (r) [y, m, d] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/))) [d, m, y] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d || y < 1850 || y > 2100) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Whole rupees from a number or a string like "1,00,000" / "₹ 5,00,000.00"; null otherwise. */
export function toRupees(v: unknown): number | null {
  if (v == null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
  const s = String(v).replace(/[₹,\s]|INR|RS\.?/gi, "");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  return Math.round(Number(s));
}

export function toChargeStatus(v: unknown): RegistryCharge["status"] {
  const s = String(v ?? "").trim().toLowerCase();
  if (/^(open|active|created|modified|subsisting)/.test(s)) return "open";
  if (/^(satisfied|closed|released)/.test(s)) return "satisfied";
  return "unknown";
}

const text = (v: unknown, max: number) => {
  if (v == null) return null;
  const s = String(v).replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : null;
};

/** Rejects strings that look like contact details so they cannot slip in through a name field. */
const looksLikeContact = (s: string) => /@|\+?\d[\d\s-]{8,}\d/.test(s);

/* ---------------------------------------------------------------------------
 * Generic JSON mapping (licensed provider responses).
 * ------------------------------------------------------------------------- */
export type FieldMapping = {
  /** Dot path to the company object inside the response ("" = the root). */
  record?: string;
  fields?: Partial<Record<Exclude<keyof RegistryRecord, "directors" | "charges">, string>>;
  directors?: { path: string; din: string; name: string; designation?: string; appointedOn?: string; ceasedOn?: string };
  charges?: { path: string; chargeId?: string; lender?: string; amount?: string; createdOn?: string; status?: string };
};

export const DEFAULT_MAPPING: Required<FieldMapping> = {
  record: "",
  fields: {
    cinOrLlpin: "cin", legalName: "company_name", incorporationDate: "date_of_incorporation", roc: "roc",
    companyStatus: "company_status", authorisedCapital: "authorised_capital", paidUpCapital: "paid_up_capital",
    registeredAddress: "registered_address", lastAgmDate: "last_agm_date",
  },
  directors: { path: "directors", din: "din", name: "name", designation: "designation", appointedOn: "appointed_on", ceasedOn: "ceased_on" },
  charges: { path: "charges", chargeId: "charge_id", lender: "charge_holder", amount: "amount", createdOn: "created_on", status: "status" },
};

/** Reads a dot path ("data.company.cin", "items.0.name"). */
export function getPath(obj: unknown, path: string | undefined): unknown {
  if (!path) return obj;
  let cur: unknown = obj;
  for (const part of path.split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/** Maps a provider JSON payload to a RegistryRecord, dropping anything invalid or out of scope. */
export function applyMapping(json: unknown, mapping: FieldMapping = DEFAULT_MAPPING): RegistryRecord | null {
  const m = { ...DEFAULT_MAPPING, ...mapping, fields: { ...DEFAULT_MAPPING.fields, ...(mapping.fields ?? {}) } };
  const root = getPath(json, m.record);
  if (root == null || typeof root !== "object" || Array.isArray(root)) return null;
  const f = (k: keyof typeof m.fields) => getPath(root, m.fields[k]);
  const id = cleanId(text(f("cinOrLlpin"), 25));
  const rec: RegistryRecord = {
    cinOrLlpin: identifierKind(id) ? id : null,
    legalName: text(f("legalName"), 300),
    incorporationDate: toIsoDate(f("incorporationDate")),
    roc: text(f("roc"), 80),
    companyStatus: text(f("companyStatus"), 80),
    authorisedCapital: toRupees(f("authorisedCapital")),
    paidUpCapital: toRupees(f("paidUpCapital")),
    registeredAddress: text(f("registeredAddress"), 600),
    lastAgmDate: toIsoDate(f("lastAgmDate")),
    directors: [],
    charges: [],
  };
  const dirs = getPath(root, m.directors.path);
  if (Array.isArray(dirs)) {
    const seen = new Set<string>();
    for (const d of dirs) {
      const rawDin = String(getPath(d, m.directors.din) ?? "").trim();
      // Numeric JSON loses leading zeros (01234567 → 1234567).
      const din = /^\d{6,8}$/.test(rawDin) ? rawDin.padStart(8, "0") : rawDin;
      const name = text(getPath(d, m.directors.name), 200);
      if (!isValidDin(din) || /^0+$/.test(din) || !name || looksLikeContact(name) || seen.has(din)) continue;
      seen.add(din);
      rec.directors.push({
        din, name,
        designation: text(getPath(d, m.directors.designation), 120),
        appointedOn: toIsoDate(getPath(d, m.directors.appointedOn)),
        ceasedOn: toIsoDate(getPath(d, m.directors.ceasedOn)),
      });
    }
  }
  const charges = getPath(root, m.charges.path);
  if (Array.isArray(charges)) {
    for (const c of charges) {
      rec.charges.push({
        chargeId: text(getPath(c, m.charges.chargeId), 60),
        lender: text(getPath(c, m.charges.lender), 300),
        amount: toRupees(getPath(c, m.charges.amount)),
        createdOn: toIsoDate(getPath(c, m.charges.createdOn)),
        status: toChargeStatus(getPath(c, m.charges.status)),
      });
    }
  }
  return rec;
}

/* ---------------------------------------------------------------------------
 * Licensed provider (disabled by default).
 * ------------------------------------------------------------------------- */
export type LicensedConfig = {
  url?: string; // template with {cin} and/or {name}
  key?: string;
  authHeader?: string; // default "Authorization"
  authScheme?: string; // default "Bearer"; "" sends the key as-is
  mapping?: FieldMapping;
  sourceName?: string;
  minIntervalMs?: number; // spec rule 5: ≥ 2 s per domain
  confidence?: number;
};

export function licensedConfigFromEnv(e: Record<string, string | undefined> = process.env): LicensedConfig {
  let mapping: FieldMapping | undefined;
  if (e.MCA_PROVIDER_MAPPING) {
    try {
      mapping = JSON.parse(e.MCA_PROVIDER_MAPPING) as FieldMapping;
    } catch {
      throw new Error("MCA_PROVIDER_MAPPING is not valid JSON (see docs/ENTITIES.md)");
    }
  }
  return {
    url: e.MCA_PROVIDER_URL || undefined,
    key: e.MCA_PROVIDER_KEY || undefined,
    authHeader: e.MCA_PROVIDER_AUTH_HEADER || undefined,
    authScheme: e.MCA_PROVIDER_AUTH_SCHEME,
    mapping,
    sourceName: e.MCA_PROVIDER_NAME || undefined,
  };
}

type FetchFn = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ status: number; json(): Promise<unknown> }>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createLicensedProvider(cfg: LicensedConfig = licensedConfigFromEnv(), fetchFn: FetchFn = fetch as unknown as FetchFn): RegistryProvider {
  const sourceName = cfg.sourceName ?? "MCA data via licensed provider";
  const minInterval = cfg.minIntervalMs ?? 2500;
  let lastCall = 0;
  const prov = (url: string | null, confidence = cfg.confidence ?? 0.9): Provenance => ({
    source_name: sourceName, source_url: url, fetched_at: new Date().toISOString(), confidence, extraction_method: "api",
  });
  const result = (status: RegistryStatus, errorCode: string | null, notes: string, url: string | null = null, record: RegistryRecord | null = null): RegistryResult =>
    ({ status, record, provenance: prov(url), errorCode, notes });

  return {
    code: "mca",
    enabled: () => Boolean(cfg.url && cfg.key),
    async lookup(q) {
      if (!cfg.url || !cfg.key) {
        return result("blocked_auth", "no_licensed_credentials", "MCA portal is CAPTCHA-gated; set MCA_PROVIDER_URL and MCA_PROVIDER_KEY for a licensed provider, or enter data manually.");
      }
      const cin = cleanId(q.cinOrLlpin);
      if (cfg.url.includes("{cin}") && !identifierKind(cin) && !cfg.url.includes("{name}")) {
        return result("not_found", "no_cin", "Provider URL needs a CIN/LLPIN and none is recorded for this promoter.");
      }
      const url = cfg.url.replace("{cin}", encodeURIComponent(cin)).replace("{name}", encodeURIComponent(q.legalName));
      const headers: Record<string, string> = { Accept: "application/json" };
      const scheme = cfg.authScheme ?? "Bearer";
      headers[cfg.authHeader ?? "Authorization"] = scheme ? `${scheme} ${cfg.key}` : cfg.key;
      // Redacted URL for provenance: never store the key, even if a template put it in the query string.
      const safeUrl = url.split(cfg.key).join("***");

      for (let attempt = 0; attempt < 3; attempt++) {
        const wait = lastCall + minInterval + Math.floor(Math.random() * 500) - Date.now();
        if (wait > 0) await sleep(wait);
        lastCall = Date.now();
        let res: { status: number; json(): Promise<unknown> };
        try {
          res = await fetchFn(url, { headers, signal: AbortSignal.timeout(20_000) });
        } catch (e) {
          if (attempt === 2) return result("failed", "network", e instanceof Error ? e.message : "network error", safeUrl);
          await sleep(2 ** attempt * 2000);
          continue;
        }
        if (res.status === 401 || res.status === 403) return result("blocked_auth", `http_${res.status}`, "Provider rejected the credentials.", safeUrl);
        if (res.status === 404) return result("not_found", null, "Provider has no record.", safeUrl);
        if (res.status === 429 || res.status >= 500) {
          if (attempt === 2) return result("failed", `http_${res.status}`, "Provider unavailable after 3 attempts.", safeUrl);
          await sleep(2 ** attempt * 4000);
          continue;
        }
        if (res.status !== 200) return result("failed", `http_${res.status}`, "Unexpected response.", safeUrl);
        const rec = applyMapping(await res.json().catch(() => null), cfg.mapping);
        if (!rec) return result("not_found", "unmapped", "Response did not contain a company object at the mapped path.", safeUrl);
        return result(rec.cinOrLlpin ? "done" : "partial", null, "", safeUrl, rec);
      }
      return result("failed", "exhausted", "", safeUrl);
    },
  };
}

/* ---------------------------------------------------------------------------
 * Manual provider: an editor's entry from a document they have seen.
 * ------------------------------------------------------------------------- */
export function createManualProvider(entry: { record: Partial<RegistryRecord>; sourceNote: string; confidence: number }): RegistryProvider {
  return {
    code: "manual",
    enabled: () => true,
    async lookup() {
      if (entry.sourceNote.trim().length < 5) throw new Error("A source note is required for manual entry.");
      return {
        status: "done",
        record: { ...emptyRecord(), ...entry.record },
        provenance: {
          source_name: "Manual entry", source_url: /^https?:\/\//i.test(entry.sourceNote.trim()) ? entry.sourceNote.trim() : null,
          fetched_at: new Date().toISOString(), confidence: entry.confidence, extraction_method: "manual",
        },
        errorCode: null,
        notes: entry.sourceNote.trim(),
      };
    },
  };
}
