import { describe, expect, it } from "vitest";
import { approximateLabel } from "./address";
import { AREA_PIN_M, hasSitePinSql, isAreaPin, needsPinSql } from "./area-pin";

describe("area pins", () => {
  it("only an accuracy of 1.5 km or more is an area pin", () => {
    expect([null, undefined, 50, 1000, AREA_PIN_M, "4500"].map(isAreaPin)).toEqual([false, false, false, false, true, true]);
  });
  it("is always labelled approximate", () => expect(approximateLabel(AREA_PIN_M)).toBe("Location approximate (±1.5 km)"));
  it("a verified pin never needs a pin", () => {
    expect(needsPinSql()).not.toContain("verified");
    expect(hasSitePinSql("x")).toContain("x.location_status = 'verified'");
  });
});
