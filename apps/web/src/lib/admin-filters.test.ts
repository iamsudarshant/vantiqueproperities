import { describe, expect, it } from "vitest";
import { filterHref, filterParams, hasActiveFilters, likeEscape, orderBy, parseFilters, searchClause, Where } from "./admin-filters";

const SPEC = { q: true, dates: true, score: { min: 0, max: 1 }, selects: { status: ["pending", "approved"] as const }, sorts: ["score", "name"] } as const;

describe("parseFilters", () => {
  it("parses valid params", () => {
    const f = parseFilters({ q: "  Lodha   Park ", status: "approved", from: "2026-01-01", to: "2026-02-01", min: "0.7", max: "0.9", sort: "name", dir: "asc", page: "3" }, SPEC);
    expect(f).toMatchObject({ q: "Lodha Park", sel: { status: "approved" }, from: "2026-01-01", to: "2026-02-01", min: 0.7, max: 0.9, sort: "name", dir: "asc", page: 3 });
    expect(hasActiveFilters(f)).toBe(true);
  });
  it("drops anything not allowlisted or malformed (never throws)", () => {
    const f = parseFilters({ status: "deleted'; DROP TABLE x", from: "2026-02-30", to: "yesterday", min: "abc", max: "1e400", sort: "password", dir: "sideways", page: "1e20" }, SPEC);
    expect(f).toMatchObject({ q: "", sel: { status: null }, from: null, to: null, min: null, max: null, sort: "score", dir: "desc" });
    expect(f.page).toBe(10_000);
    expect(hasActiveFilters(f)).toBe(false);
  });
  it("clamps ranges, swaps reversed ranges and dates, refuses over-long search", () => {
    const f = parseFilters({ min: "5", max: "-2", from: "2026-05-01", to: "2026-01-01", q: "x".repeat(150) }, SPEC);
    expect([f.min, f.max]).toEqual([0, 1]);
    expect([f.from, f.to]).toEqual(["2026-01-01", "2026-05-01"]);
    expect(f.q).toBe("");
  });
  it("takes the first value of repeated params", () => {
    expect(parseFilters({ status: ["approved", "pending"] }, SPEC).sel.status).toBe("approved");
  });
  it("ignores fields the spec does not declare", () => {
    const f = parseFilters({ q: "abc", min: "0.5", from: "2026-01-01" }, { selects: {} });
    expect([f.q, f.min, f.from, f.sort]).toEqual(["", null, null, null]);
  });
});

describe("SQL helpers", () => {
  it("escapes LIKE wildcards and builds a placeholder per column", () => {
    expect(likeEscape("50%_off\\")).toBe("50\\%\\_off\\\\");
    expect(searchClause(["p.name", "r.rera_id"], "a%b")).toEqual({ sql: "(p.name LIKE ? OR r.rera_id LIKE ?)", params: ["%a\\%b%", "%a\\%b%"] });
    expect(searchClause(["p.name"], "")).toBeNull();
  });
  it("Where collects parts and params in order", () => {
    const w = new Where("c.status = 'pending'")
      .addIf(null, "x = ?", 1)
      .addIf("ongoing", "p.s = ?", "ongoing")
      .range("c.score", 0.5, null)
      .dateRange("c.created_at", "2026-01-01", "2026-01-31");
    expect(w.sql).toBe("c.status = 'pending' AND p.s = ? AND c.score >= ? AND c.created_at >= ? AND c.created_at < DATE_ADD(?, INTERVAL 1 DAY)");
    expect(w.params).toEqual(["ongoing", 0.5, "2026-01-01 00:00:00", "2026-01-31"]);
    expect(new Where().sql).toBe("1=1");
  });
  it("orderBy only uses allowlisted columns", () => {
    const f = parseFilters({ sort: "name", dir: "asc" }, SPEC);
    expect(orderBy(f, { score: "c.score", name: "p.name" }, "c.id")).toBe("p.name ASC, c.id");
    expect(orderBy(parseFilters({ sort: "1;DROP" }, SPEC), { score: "c.score", name: "p.name" })).toBe("c.score DESC");
  });
});

describe("query strings", () => {
  it("round-trips filters and keeps them on pagination links", () => {
    const f = parseFilters({ q: "Thane", status: "pending", min: "0.85", sort: "score", dir: "desc", page: "2" }, SPEC);
    expect(filterParams(f)).toEqual({ q: "Thane", status: "pending", min: "0.85", sort: "score", dir: "desc" });
    expect(filterHref("/admin/locations", f, { page: 3 })).toBe("/admin/locations?q=Thane&status=pending&min=0.85&sort=score&dir=desc&page=3");
    expect(filterHref("/admin/locations", f, { page: 1, status: null }, { tab: "x" })).toBe("/admin/locations?tab=x&q=Thane&min=0.85&sort=score&dir=desc");
    const back = parseFilters(Object.fromEntries(new URLSearchParams(filterHref("/a", f).split("?")[1])), SPEC);
    expect(back).toMatchObject({ q: "Thane", min: 0.85, sel: { status: "pending" }, page: 2 });
  });
});
