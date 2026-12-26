import { describe, expect, it } from "vitest";
import { completionPresets } from "./FilterPanel";

describe("completionPresets", () => {
  it("builds year ranges from the current year", () => {
    const p = completionPresets(new Date("2026-12-27T00:00:00Z"));
    expect(p.map((x) => [x.label, x.from, x.to])).toEqual([
      ["By 2027", 2026, 2027],
      ["2027–2029", 2027, 2029],
      ["2030 or later", 2030, null],
      ["Before 2026", null, 2025],
    ]);
  });
});
