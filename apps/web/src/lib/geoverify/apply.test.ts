import { describe, expect, it } from "vitest";
import { distanceM } from "../geo/osm-match";
import { decidePending, unsafeReason, type PendingCand } from "./apply";

const c = (id: number, score: number, lat = 19.2, lng = 72.97, evidence: Record<string, unknown> = {}): PendingCand => ({ id, lat, lng, score, evidence });

describe("bulk apply of pending candidates", () => {
  it("applies a single candidate at or above the floor", () => {
    expect(decidePending([c(1, 0.5)], 0.5, distanceM).apply?.id).toBe(1);
    expect(decidePending([c(1, 0.49)], 0.5, distanceM).apply).toBeNull();
  });
  it("merges competitors within 250 m and applies the best", () => {
    const d = decidePending([c(1, 0.6), c(2, 0.65, 19.2015)], 0.5, distanceM);
    expect(d.apply?.id).toBe(2);
    expect(d.reason).toMatch(/merged/);
  });
  it("applies the best of far-apart competitors only with a margin ≥ 0.15", () => {
    expect(decidePending([c(1, 0.65), c(2, 0.5, 19.25)], 0.5, distanceM).apply?.id).toBe(1);
    expect(decidePending([c(1, 0.65), c(2, 0.6, 19.25)], 0.5, distanceM).apply).toBeNull();
  });
  it("never applies locality matches or boundary contradictions", () => {
    expect(unsafeReason(c(1, 0.6, 19.2, 72.97, { guard: "name is a locality (TALOJA)" }))).toMatch(/locality/);
    expect(unsafeReason(c(1, 0.6, 19.2, 72.97, { geoverify: { boundary: { insideLocal: false } } }))).toMatch(/taluka/);
    expect(unsafeReason(c(1, 0.5, 19.2, 72.97, { geoverify: { boundary: { insideLocal: true, pincode: { status: "inconsistent" } } } }))).toMatch(/pincode/);
    expect(unsafeReason(c(1, 0.6, 19.2, 72.97, { insideTaluka: false }))).toMatch(/taluka/);
    const d = decidePending([c(1, 0.6, 19.2, 72.97, { guard: "name is a locality (X)" }), c(2, 0.55, 19.3)], 0.5, distanceM);
    expect(d.apply?.id).toBe(2); // the unsafe one is ignored, not counted as a competitor
  });
});
