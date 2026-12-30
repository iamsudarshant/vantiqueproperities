import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  rows: [] as { project_id: number | null; target_key: string; is_public: number }[],
  query: vi.fn(),
  pool: vi.fn(),
}));
vi.mock("./db", () => ({
  query: db.query,
  execute: vi.fn(),
  pool: db.pool,
}));
// lib/auth pulls next/headers; only hasRole is needed here.
vi.mock("./auth", () => {
  const RANK = { user: 0, agent: 1, editor: 2, admin: 3 } as const;
  return { hasRole: (u: { role: keyof typeof RANK } | null, min: keyof typeof RANK) => !!u && RANK[u.role] >= RANK[min] };
});

import {
  accessFor, accessResolver, canSeeFullDossier, cardFields, defaultAccess, fieldVisible, fullAccess, getPublicAccess, historyFieldKey, homeForRole,
  invalidatePublicAccessCache, listCacheControl, listFields, PUBLIC_ACCESS_REGISTRY, PUBLIC_DOSSIER_MODULES, publicFilters, redactCard, redactCards,
  redactFeatures, redactMapProps, resetAccessRule, resolvePublicAccess, resolverFromRules, safeNext, setAccessRule,
  PUBLIC_MAX_PAGE, publicPageCapped, searchScope, visiblePages, type FilterLike,
} from "./access";

const user = (role: "user" | "agent" | "editor" | "admin") => ({ id: 1, email: "x@y", phone: null, label: "x@y", fullName: null, role, mustChangeMpin: false });

beforeEach(() => {
  vi.clearAllMocks();
  db.rows = [];
  db.query.mockImplementation(async () => db.rows);
  invalidatePublicAccessCache();
});

describe("canSeeFullDossier / homeForRole", () => {
  it("staff = agent and above", () => {
    expect(canSeeFullDossier(null)).toBe(false);
    expect(canSeeFullDossier(user("user"))).toBe(false);
    for (const r of ["agent", "editor", "admin"] as const) expect(canSeeFullDossier(user(r))).toBe(true);
  });
  it("lands staff on /admin and buyers on /account", () => {
    expect(homeForRole("user")).toBe("/account");
    expect(homeForRole("agent")).toBe("/admin");
    expect(homeForRole("editor")).toBe("/admin");
    expect(homeForRole("admin")).toBe("/admin");
  });
});

describe("safeNext (open-redirect guard)", () => {
  it("keeps same-origin paths with query and hash", () => {
    expect(safeNext("/projects/x")).toBe("/projects/x");
    expect(safeNext("/projects/x?tab=1#m-land")).toBe("/projects/x?tab=1#m-land");
    expect(safeNext("/")).toBe("/");
    expect(safeNext("  /account  ")).toBe("/account");
  });
  it.each([
    "//evil.com", "//evil.com/x", "/\\evil.com", "\\\\evil.com", "/\\/evil.com", "https://x", "http://evil.com/a", "javascript:alert(1)",
    "JAVASCRIPT:alert(1)", "data:text/html,x", "evil.com", "/x%0d%0aSet-Cookie:a=b", "/x\r\nSet-Cookie:a=b", "/x\nfoo", "/%2F%2Fevil.com",
    "/%5Cevil.com", "/x%00", "", "   ", "/login", "/login?next=/admin", "/" + "a".repeat(600),
  ])("rejects %j", (bad) => {
    expect(safeNext(bad)).toBeNull();
  });
  it("rejects non-strings", () => {
    for (const bad of [null, undefined, 1, {}, ["/x"]]) expect(safeNext(bad)).toBeNull();
  });
});

describe("registry", () => {
  it("has unique keys, fields point at existing sections, the C1 constant matches", () => {
    const keys = PUBLIC_ACCESS_REGISTRY.map((i) => i.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const i of PUBLIC_ACCESS_REGISTRY) {
      if ("section" in i && i.section) expect(keys).toContain(i.section);
    }
    expect(PUBLIC_DOSSIER_MODULES).toEqual(["overview"]);
  });
  it("defaults reproduce the F1 lock", () => {
    const a = defaultAccess();
    for (const k of ["header", "overview", "facts", "registration", "registration.history", "facts.units", "facts.completion", "overview.media", "overview.brochures"] as const) {
      expect(a[k]).toBe(true);
    }
    for (const k of ["header.address", "facts.address", "facts.location", "overview.riskBand", "overview.coverage"] as const) expect(a[k]).toBe(false);
    const modules = PUBLIC_ACCESS_REGISTRY.filter((i) => i.key.startsWith("m-"));
    expect(modules).toHaveLength(15);
    for (const m of modules) expect(a[m.key]).toBe(false);
    for (const k of ["fixed.pendingReview", "fixed.manualReview", "fixed.reviewStates", "fixed.fileLinks"] as const) expect(a[k]).toBe(false);
  });
});

describe("resolvePublicAccess", () => {
  it("per-project override > global rule > default", () => {
    const g = new Map([["m-land", true], ["facts.units", true]]);
    const p = new Map([["facts.units", false]]);
    const a = resolvePublicAccess(g, p);
    expect(a["m-land"]).toBe(true);
    expect(a["facts.units"]).toBe(false);
    expect(a["m-risk"]).toBe(false);
    expect(resolvePublicAccess(g, new Map())["facts.units"]).toBe(true);
  });
  it("non-lockable items ignore stored rules", () => {
    const forced = new Map([["fixed.pendingReview", true], ["fixed.fileLinks", true], ["header", false]]);
    const a = resolvePublicAccess(forced, forced);
    expect(a["fixed.pendingReview"]).toBe(false);
    expect(a["fixed.fileLinks"]).toBe(false);
    expect(a.header).toBe(true);
  });
  it("a field shows only when its section shows", () => {
    const a = resolvePublicAccess(new Map([["facts", false]]), new Map());
    expect(a["facts.units"]).toBe(true);
    expect(fieldVisible(a, "facts.units")).toBe(false);
    expect(fieldVisible(defaultAccess(), "facts.units")).toBe(true);
    expect(fieldVisible(defaultAccess(), "facts.location")).toBe(false);
  });
  it("staff get everything", async () => {
    expect(Object.values(fullAccess()).every(Boolean)).toBe(true);
    expect(Object.values(await accessFor(user("agent"), 1)).every(Boolean)).toBe(true);
    expect(db.query).not.toHaveBeenCalled();
  });
});

describe("getPublicAccess", () => {
  it("reads stored rules once (cached) and resolves per project", async () => {
    db.rows = [
      { project_id: null, target_key: "m-land", is_public: 1 },
      { project_id: 7, target_key: "facts.units", is_public: 0 },
      { project_id: null, target_key: "fixed.manualReview", is_public: 1 },
      { project_id: null, target_key: "not-a-key", is_public: 1 },
    ];
    const a7 = await getPublicAccess(7);
    const a8 = await getPublicAccess(8);
    expect(a7["m-land"]).toBe(true);
    expect(a7["facts.units"]).toBe(false);
    expect(a8["facts.units"]).toBe(true);
    expect(a7["fixed.manualReview"]).toBe(false);
    expect(db.query).toHaveBeenCalledTimes(1);
    invalidatePublicAccessCache();
    await getPublicAccess(7);
    expect(db.query).toHaveBeenCalledTimes(2);
  });
  it("falls back to the locked defaults when the table cannot be read", async () => {
    db.query.mockRejectedValueOnce(new Error("ER_NO_SUCH_TABLE"));
    expect(await getPublicAccess(1)).toEqual(defaultAccess());
    expect((await accessFor(null, 1))["m-final"]).toBe(false);
  });
});

describe("setAccessRule / resetAccessRule", () => {
  function fakeConn(existing: { id: number; is_public: number | null } | null) {
    const calls: [string, unknown[]][] = [];
    const conn = {
      calls,
      beginTransaction: vi.fn(async () => {}),
      commit: vi.fn(async () => {}),
      rollback: vi.fn(async () => {}),
      release: vi.fn(),
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        calls.push([sql, params]);
        if (/FROM projects/.test(sql)) return [[{ id: 5 }]];
        if (/FROM public_access_rules/.test(sql)) return [existing ? [existing] : []];
        return [{ affectedRows: 1 }];
      }),
    };
    db.pool.mockReturnValue({ getConnection: async () => conn });
    return conn;
  }

  it("refuses unknown and fixed items", async () => {
    await expect(setAccessRule(1, null, "nope", true)).rejects.toThrow(/Unknown/);
    await expect(setAccessRule(1, null, "fixed.pendingReview", true)).rejects.toThrow(/fixed/);
    await expect(resetAccessRule(1, null, "header")).rejects.toThrow(/fixed/);
  });
  it("upserts and audits access.rule.set with before/after", async () => {
    const conn = fakeConn(null);
    expect(await setAccessRule(3, 5, "facts.units", false)).toBe(true);
    const audit = conn.calls.find(([s]) => s.includes("audit_log"))!;
    expect(audit[1]).toEqual([3, "access.rule.set", "public_access", "5:facts.units", JSON.stringify({ scope: 5, key: "facts.units", before: "inherit", after: "locked" })]);
    expect(conn.commit).toHaveBeenCalled();
  });
  it("does nothing when the value is unchanged", async () => {
    const conn = fakeConn({ id: 1, is_public: 1 });
    expect(await setAccessRule(3, null, "m-land", true)).toBe(false);
    expect(conn.calls.some(([s]) => s.includes("audit_log"))).toBe(false);
  });
  it("reset clears the rule without deleting it and audits access.rule.reset", async () => {
    const conn = fakeConn({ id: 9, is_public: 1 });
    expect(await resetAccessRule(3, null, "m-land")).toBe(true);
    expect(conn.calls.some(([s]) => /DELETE/i.test(s))).toBe(false);
    expect(conn.calls.find(([s]) => s.startsWith("UPDATE public_access_rules"))![1]).toEqual([3, 9]);
    const audit = conn.calls.find(([s]) => s.includes("audit_log"))!;
    expect(audit[1][1]).toBe("access.rule.reset");
  });
});

describe("historyFieldKey", () => {
  it("maps registry history fields to the policy key that governs them", () => {
    expect(historyFieldKey("proposed_completion")).toBe("facts.completion");
    expect(historyFieldKey("total_units")).toBe("facts.units");
    expect(historyFieldKey("promoter_name_raw")).toBe("registration.promoter");
    expect(historyFieldKey("pincode")).toBe("facts.address");
    expect(historyFieldKey("status")).toBeNull();
  });
});

/* ------------------------------------------------------------------ list surfaces (owner decision 2026-11-24) */

const CARD = {
  id: 7, slug: "x", name: "X", projectType: "residential", completion: "2028-06-30", totalUnits: 4371, priceMin: 12_500_000, priceConfidence: "verified",
  address: "12 Lockwood Lane, Malad West, Mumbai 400064", pincode: "400064", lat: 19.12, lng: 72.83, accuracyM: 50, taluka: "Malad", district: "Mumbai Suburban",
};
const PROPS = {
  id: 7, slug: "x", completion: "2028-06", units: 4371, ptype: "residential", addr: "12 Lockwood Lane", acc: 50, priceMin: 1, priceConf: "verified", priceMax: 2,
  priceBasis: "verified", priceLabel: "Verified price", priceAsOf: "2026-11-01", img: "/m/a.jpg", imgW: 10, imgH: 10, imgCredit: "Dev",
};
const feature = (id: number) => ({ type: "Feature" as const, id, geometry: { type: "Point" as const, coordinates: [72.8, 19.1] as [number, number] }, properties: { ...PROPS, id } });
const rules = (global: [string, boolean][], byProject: [number, [string, boolean][]][] = []) => ({
  global: new Map(global), byProject: new Map(byProject.map(([id, r]) => [id, new Map(r)])),
});
const staffResolver = { staff: true, global: fullAccess(), of: () => fullAccess() };

describe("registry: list surfaces", () => {
  it("adds a fixed-public lists section with a lockable, sensitive map-pin field that defaults to public", () => {
    const lists = PUBLIC_ACCESS_REGISTRY.find((i) => i.key === "lists")!;
    const pins = PUBLIC_ACCESS_REGISTRY.find((i) => i.key === "lists.mapPins")!;
    expect(lists).toMatchObject({ kind: "section", defaultPublic: true, lockable: false });
    expect(pins).toMatchObject({ kind: "field", section: "lists", defaultPublic: true, lockable: true, sensitive: true });
    expect(resolvePublicAccess(new Map([["lists", false]]), new Map()).lists).toBe(true); // fixed
  });
});

describe("cardFields", () => {
  it("maps card values to the project-page keys (defaults: address and accuracy locked, the rest public)", () => {
    expect(cardFields(defaultAccess())).toEqual({
      type: true, completion: true, units: true, price: true, address: false, accuracy: false, pin: true, media: true,
      configurations: false, registrationDates: true, nearby: false,
    });
    expect(Object.values(cardFields(fullAccess())).every(Boolean)).toBe(true);
  });
  it("media needs its section; the hero-style fields follow their own key", () => {
    const a = resolvePublicAccess(new Map([["overview", false], ["facts", false]]), new Map());
    expect(cardFields(a).media).toBe(false);
    expect(cardFields(a).units).toBe(true);
  });
});

describe("redactCard / redactCards", () => {
  it("an area pin keeps its accuracy for the public, so it is labelled approximate; a finer one stays hidden", () => {
    expect(redactCard({ ...CARD, accuracyM: 2500 }, defaultAccess()).accuracyM).toBe(2500);
    expect(redactMapProps({ ...PROPS, acc: 2500 }, defaultAccess()).acc).toBe(2500);
    expect(redactMapProps({ ...PROPS, acc: 1000 }, defaultAccess()).acc).toBeNull();
    const noPin = resolvePublicAccess(new Map([["lists.mapPins", false]]), new Map());
    expect(redactCard({ ...CARD, accuracyM: 2500 }, noPin).accuracyM).toBeNull();
  });
  it("default policy: street address, PIN code and accuracy are dropped; everything else stays", () => {
    const c = redactCard(CARD, defaultAccess());
    expect(c).toMatchObject({ address: null, pincode: null, accuracyM: null, totalUnits: 4371, completion: "2028-06-30", lat: 19.12, taluka: "Malad" });
    expect(JSON.stringify(c)).not.toContain("Lockwood");
  });
  it("each locked key nulls its value (the price confidence becomes unavailable)", () => {
    const a = resolvePublicAccess(new Map([["facts.units", false], ["facts.completion", false], ["facts.price", false], ["facts.type", false], ["lists.mapPins", false]]), new Map());
    expect(redactCard(CARD, a)).toMatchObject({ totalUnits: null, completion: null, priceMin: null, priceConfidence: "unavailable", projectType: null, lat: null, lng: null });
  });
  it("an unlocked address is kept", () => {
    expect(redactCard(CARD, resolvePublicAccess(new Map([["header.address", true]]), new Map())).address).toBe(CARD.address);
  });
  it("per-project overrides apply to that card only; staff get the cards unchanged", () => {
    const r = resolverFromRules(rules([], [[7, [["facts.units", false]]]]));
    const out = redactCards([CARD, { ...CARD, id: 8 }], r);
    expect(out.map((c) => c.totalUnits)).toEqual([null, 4371]);
    expect(redactCards([CARD], staffResolver)[0]).toBe(CARD);
  });
});

describe("redactMapProps / redactFeatures", () => {
  it("strips the locked popup values", () => {
    const a = resolvePublicAccess(new Map([["facts.price", false], ["overview.media", false]]), new Map());
    const p = redactMapProps(PROPS, a);
    expect(p).toMatchObject({
      addr: null, acc: null, priceMin: null, priceMax: null, priceBasis: null, priceLabel: null, priceAsOf: null, priceConf: "unavailable", img: null, imgCredit: null, units: 4371,
    });
  });
  it("drops the features whose pin is locked (globally or for one project)", () => {
    const one = resolverFromRules(rules([], [[2, [["lists.mapPins", false]]]]));
    expect(redactFeatures([feature(1), feature(2)], one).map((f) => f.id)).toEqual([1]);
    const all = resolverFromRules(rules([["lists.mapPins", false]]));
    expect(redactFeatures([feature(1)], all, redactMapProps)).toEqual([]);
    expect(redactFeatures([feature(1)], staffResolver, redactMapProps)[0].properties.addr).toBe("12 Lockwood Lane");
  });
  it("redacts full cards and leaves slim pins as they are", () => {
    const r = resolverFromRules(null);
    expect(redactFeatures([feature(1)], r, redactMapProps)[0].properties.addr).toBeNull();
    expect(redactFeatures([feature(1)], r)[0].properties.addr).toBe("12 Lockwood Lane");
  });
});

describe("publicFilters", () => {
  const F = { minUnits: 500, from: 2026, to: 2030, sort: "units_desc", bbox: [72, 19, 73, 20], view: [72, 19, 73, 20], page: 3, q: "x" };
  it("keeps every filter under the defaults (search limited: the address is locked) and for staff", () => {
    expect(publicFilters(F, resolverFromRules(null))).toEqual({ ...F, publicSearch: true });
    expect(publicFilters({ ...F, sort: "registered_desc" }, resolverFromRules(null)).sort).toBe("registered_desc");
    const locked = resolverFromRules(rules([["facts.units", false]]));
    expect(publicFilters(F, { ...locked, staff: true })).toBe(F);
  });
  it("drops filters and sorts on locked values (global policy)", () => {
    const r = resolverFromRules(rules([["facts.units", false], ["facts.completion", false], ["registration.dates", false], ["lists.mapPins", false]]));
    expect(publicFilters(F, r)).toEqual({ ...F, minUnits: null, from: null, to: null, sort: "relevance", bbox: null, view: null, publicSearch: true });
    expect(publicFilters({ ...F, sort: "completion_asc" }, r).sort).toBe("relevance");
    expect(publicFilters({ ...F, sort: "registered_desc" }, r).sort).toBe("relevance");
    expect(publicFilters({ ...F, sort: "name_asc" }, r).sort).toBe("name_asc");
  });
});

describe("publicFilters: address, type and per-project overrides (review 2026-11-24)", () => {
  const F: FilterLike = { minUnits: 500, from: 2026, to: 2030, sort: "units_desc", bbox: null, view: [72, 19, 73, 20], page: 1, q: "400064", type: ["residential"], locality: "400064", village: "Malad" };
  it("drops the PIN-code locality and village filters and limits the search while header.address is locked (default)", () => {
    const out = publicFilters(F, resolverFromRules(null));
    expect(out).toMatchObject({ locality: null, village: null, publicSearch: true, type: ["residential"] });
  });
  it("keeps them when the address is public", () => {
    const out = publicFilters(F, resolverFromRules(rules([["header.address", true]])));
    expect(out).toMatchObject({ locality: "400064", village: "Malad" });
    expect(out.publicSearch).toBeUndefined();
  });
  it("drops the type filter when the project type is locked globally", () => {
    expect(publicFilters(F, resolverFromRules(rules([["facts.type", false]]))).type).toEqual([]);
  });
  it("lists projects whose own override locks a filtered / sorted value (units, completion, type, dates, pin, address)", () => {
    const r = resolverFromRules(rules([["header.address", true]], [
      [7, [["facts.units", false], ["facts.type", false]]],
      [8, [["facts.completion", false], ["registration.dates", false], ["lists.mapPins", false], ["header.address", false]]],
      [9, [["facts.units", true]]], // unlocking only: nothing to hide
    ]));
    expect(publicFilters(F, r).lockedIds).toEqual({ units: [7], type: [7], completion: [8], registrationDates: [8], pin: [8], address: [8] });
    expect(searchScope(r)).toEqual({ address: true, addressLockedIds: [8] });
  });
  it("a value locked globally is dropped, not listed per project; staff: untouched", () => {
    const r = resolverFromRules(rules([["facts.units", false]], [[7, [["facts.units", false]]]]));
    const out = publicFilters(F, r);
    expect(out.minUnits).toBeNull();
    expect(out.lockedIds?.units).toBeUndefined();
    expect(publicFilters(F, staffResolver)).toBe(F);
    expect(searchScope(staffResolver)).toEqual({ address: true, addressLockedIds: [] });
    expect(searchScope(resolverFromRules(null))).toEqual({ address: false, addressLockedIds: [] });
  });
});

describe("public page depth", () => {
  it("caps public visitors at PUBLIC_MAX_PAGE; staff are never capped", () => {
    const pub = resolverFromRules(null);
    expect(publicPageCapped(pub, PUBLIC_MAX_PAGE)).toBe(false);
    expect(publicPageCapped(pub, PUBLIC_MAX_PAGE + 1)).toBe(true);
    expect(publicPageCapped(staffResolver, 10_000)).toBe(false);
    expect(visiblePages(pub, 945)).toBe(PUBLIC_MAX_PAGE);
    expect(visiblePages(pub, 3)).toBe(3);
    expect(visiblePages(staffResolver, 945)).toBe(945);
  });
});

describe("accessResolver", () => {
  it("staff: everything, no rules read", async () => {
    const r = await accessResolver(user("editor"));
    expect(r.staff).toBe(true);
    expect(r.of(1)["m-final"]).toBe(true);
    expect(db.query).not.toHaveBeenCalled();
  });
  it("buyers and anonymous visitors: one rules read, per-project resolution (memoised)", async () => {
    db.rows = [{ project_id: null, target_key: "facts.price", is_public: 0 }, { project_id: 5, target_key: "facts.price", is_public: 1 }];
    for (const viewer of [null, user("user")]) {
      invalidatePublicAccessCache();
      const r = await accessResolver(viewer);
      expect(r.staff).toBe(false);
      expect(r.global["facts.price"]).toBe(false);
      expect(r.of(5)["facts.price"]).toBe(true);
      expect(r.of(5)).toBe(r.of(5));
      expect(r.of(6)).toBe(r.global);
    }
    expect(db.query).toHaveBeenCalledTimes(2);
  });
  it("falls back to the defaults when the rules cannot be read", async () => {
    db.query.mockRejectedValueOnce(new Error("ER_NO_SUCH_TABLE"));
    const r = await accessResolver(null);
    expect(r.global).toEqual(defaultAccess());
  });
  it("list-level values follow the global policy; staff responses are never shared-cacheable", () => {
    const r = resolverFromRules(rules([["facts.units", false]], [[1, [["facts.units", true]]]]));
    expect(listFields(r).units).toBe(false);
    expect(r.of(1)["facts.units"]).toBe(true);
    expect(listCacheControl(r, "public, max-age=60")).toBe("public, max-age=60");
    expect(listCacheControl(staffResolver, "public, max-age=60")).toBe("private, no-store");
  });
});
