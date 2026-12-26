import { describe, expect, it } from "vitest";
import { filtersToParams, parseFilters } from "./filters";

describe("parseFilters", () => {
  it("defaults to every status", () => {
    const f = parseFilters(new URLSearchParams(""));
    expect(f.status).toEqual([]);
    expect(f.page).toBe(1);
    expect(f.sort).toBe("relevance");
  });
  it("accepts valid values and drops invalid ones", () => {
    const f = parseFilters(new URLSearchParams("status=active,completed,bogus&type=residential,xx&district=thane&from=2026&to=1900&sort=nope&page=-3&q=  lodha  "));
    expect(f.status).toEqual(["active", "completed"]);
    expect(f.type).toEqual(["residential"]);
    expect(f.district).toBe("thane");
    expect(f.from).toBe(2026);
    expect(f.to).toBeNull();
    expect(f.sort).toBe("relevance");
    expect(f.page).toBe(1);
    expect(f.q).toBe("lodha");
  });
  it("rejects slugs with unsafe characters", () => {
    expect(parseFilters(new URLSearchParams("district=thane';drop")).district).toBeNull();
  });
  it("explicit empty status means all statuses", () => {
    expect(parseFilters(new URLSearchParams("status=")).status).toEqual([]);
  });
});

describe("filtersToParams", () => {
  it("round-trips and omits defaults", () => {
    const f = parseFilters(new URLSearchParams("status=completed&district=thane&page=2"));
    expect(filtersToParams(f).toString()).toBe("status=completed&district=thane&page=2");
    expect(filtersToParams(parseFilters(new URLSearchParams(""))).toString()).toBe("");
  });
});
