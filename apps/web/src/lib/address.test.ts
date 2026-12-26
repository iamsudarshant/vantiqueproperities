import { describe, expect, it } from "vitest";
import { approximateLabel, cleanPart, formatAccuracy, formatProjectAddress, titleCase } from "./address";
import { areaInText, areaOfPincode, areaRankOf, areaRankSql, OTHER_RANK } from "./area-rank";
import { parseCoordinates } from "./coords";

const rera = (street: string | null, locality: string | null, pincode: string, extra: Record<string, string | null> = {}) => ({
  rera: { street, locality, village: "Borivali", taluka: "Borivali", district: "Mumbai Suburban", pincode, ...extra },
});

describe("formatProjectAddress", () => {
  it("builds street, suburb with side, city and pincode from the MahaRERA address", () => {
    expect(formatProjectAddress(rera("BHOOMI PARK ROAD", "MALAD WEST", "400095"))).toBe("Bhoomi Park Road, Malad West, Mumbai 400095");
  });
  it("puts the locality before the suburb when the filing has them the other way round", () => {
    expect(formatProjectAddress(rera("GOREGAON WEST", "SIDDHARTH NAGAR", "400104", { village: "Andheri", taluka: "Andheri" }))).toBe(
      "Siddharth Nagar, Goregaon West, Mumbai 400104",
    );
  });
  it("normalises East/West variants and spellings", () => {
    expect(formatProjectAddress(rera("Jankalyan Nagar", "Malad (W)", "400095"))).toBe("Jankalyan Nagar, Malad West, Mumbai 400095");
    expect(formatProjectAddress(rera("Pathanwadi", "Malad -East", "400097"))).toBe("Pathanwadi, Malad East, Mumbai 400097");
    expect(formatProjectAddress(rera("Bhoomi Park Road", "Charkop, Kandiwali west", "400067"))).toBe("Bhoomi Park Road, Charkop, Kandivali West, Mumbai 400067");
    expect(formatProjectAddress(rera("SINGH HOUSING COLONY", "RAGHAVENDRA MANDIR ROAD JOGESHWERI WEST", "400102"))).toBe(
      "Singh Housing Colony, Raghavendra Mandir Road, Jogeshwari West, Mumbai 400102",
    );
    expect(formatProjectAddress(rera("Link Road", "Bangur Nagar, Village Pahadi, Goregoan (West)", "400104"))).toBe(
      "Link Road, Bangur Nagar, Village Pahadi, Goregaon West, Mumbai 400104",
    );
  });
  it("drops NA / null / duplicates and the taluka when it is not the place", () => {
    expect(formatProjectAddress(rera("NA", "null", "400095"))).toBe("Malad West, Mumbai 400095");
    expect(formatProjectAddress(rera("Borivali", "Borivali", "400095"))).toBe("Malad West, Mumbai 400095");
    expect(formatProjectAddress(rera("Malwani", "Malwani", "400095"))).toBe("Malwani, Malad West, Mumbai 400095");
    expect(formatProjectAddress(rera("SWAMI VIVEKANAND ROAD", "BORIVALI WEST", "400092"))).toBe("Swami Vivekanand Road, Borivali West, Mumbai 400092");
  });
  it("takes the side from the pincode when the text has none", () => {
    expect(formatProjectAddress(rera("CHUNNILAL GIRDHARILAL MARG", "VALNAI", "400064"))).toBe("Chunnilal Girdharilal Marg, Valnai, Malad West, Mumbai 400064");
    expect(formatProjectAddress(rera("JANKALYAN NAGAR", "MALAD", "400095"))).toBe("Jankalyan Nagar, Malad West, Mumbai 400095");
  });
  it("uses the taluka as the city outside Mumbai", () => {
    expect(formatProjectAddress({ rera: { street: "Tivri", locality: "Tivri", village: "Tivari", taluka: "Vasai", district: "Palghar", pincode: "401208" } })).toBe(
      "Tivri, Vasai 401208",
    );
  });
  it("falls back to projects.address, then taluka + district", () => {
    expect(formatProjectAddress({ address: "Khar, Mumbai, Maharashtra, 400052" })).toBe("Khar, Mumbai 400052");
    expect(formatProjectAddress({ rera: { street: null, locality: null }, address: null, taluka: "Thane", district: "Thane", pincode: "400601" })).toBe("Thane 400601");
    expect(formatProjectAddress({ taluka: "Panvel", district: "Raigarh", pincode: "410206" })).toBe("Panvel, Raigarh 410206");
    expect(formatProjectAddress({})).toBeNull();
  });
});

describe("text helpers", () => {
  it("cleans and title-cases", () => {
    expect(cleanPart("  NA ")).toBeNull();
    expect(cleanPart("null")).toBeNull();
    expect(cleanPart(" Link Road, ")).toBe("Link Road");
    expect(titleCase("OFF S.V.ROAD")).toBe("Off S.V.Road");
    expect(titleCase("jankalyan nagar")).toBe("Jankalyan Nagar");
    expect(titleCase("Evershine nagar")).toBe("Evershine nagar");
  });
  it("labels approximate locations", () => {
    expect(formatAccuracy(400)).toBe("±400 m");
    expect(formatAccuracy(1500)).toBe("±1.5 km");
    expect(approximateLabel(1000)).toBe("Location approximate (±1 km)");
    expect(approximateLabel(250)).toBeNull();
    expect(approximateLabel(null)).toBeNull();
  });
});

describe("area rank", () => {
  it("ranks the priority areas in order, by text then pincode then name", () => {
    expect(areaRankOf({ addressText: "Bhoomi Park Road Malad West" })).toBe(1);
    expect(areaRankOf({ addressText: "Charkop, Kandivli East" })).toBe(2);
    expect(areaRankOf({ addressText: "Goregoan (W)" })).toBe(3);
    expect(areaRankOf({ addressText: "Jogeshwari West" })).toBe(4);
    expect(areaRankOf({ addressText: "Andheri East" })).toBe(5);
    expect(areaRankOf({ addressText: "Borivali West" })).toBe(6);
    expect(areaRankOf({ pincode: "400101" })).toBe(2);
    expect(areaRankOf({ name: "Building on CTS 283 of Kandivali West", pincode: "400601" })).toBe(2);
    expect(areaRankOf({ addressText: "Vashi", pincode: "400703", name: "Palm Beach" })).toBe(OTHER_RANK);
    // The address beats the pincode (Kandivali address on a Malad pincode).
    expect(areaRankOf({ addressText: "Kandivali West", pincode: "400064" })).toBe(2);
  });
  it("does not match inside other words", () => {
    expect(areaInText("Nirmalad Towers")).toBeNull();
    expect(areaOfPincode("400703")).toBeNull();
    expect(areaOfPincode("400095")?.side).toBe("West");
  });
  it("builds SQL with every pattern as a bound parameter (no literal ? in the SQL text besides placeholders)", () => {
    const r = areaRankSql("a.txt", "p.pincode", "p.name");
    expect(r.sql.split("?").length - 1).toBe(r.params.length);
    expect(r.params).toHaveLength(14);
    expect(r.params[0]).toMatch(/^\\b\(/);
  });
});

describe("parseCoordinates", () => {
  it("parses plain pairs and swapped pairs", () => {
    expect(parseCoordinates("19.18, 72.83")).toEqual({ lat: 19.18, lng: 72.83 });
    expect(parseCoordinates("19.203021 72.821975")).toEqual({ lat: 19.203021, lng: 72.821975 });
    expect(parseCoordinates("72.83,19.18")).toEqual({ lat: 19.18, lng: 72.83 });
    expect(parseCoordinates("lat: 19.1 lng: 72.9")).toEqual({ lat: 19.1, lng: 72.9 });
  });
  it("parses Google Maps and OpenStreetMap URLs", () => {
    expect(parseCoordinates("https://www.google.com/maps/@19.2030212,72.8219751,17z")).toEqual({ lat: 19.203021, lng: 72.821975 });
    expect(parseCoordinates("https://www.google.com/maps/place/X/@19.20,72.82,17z/data=!3m1!4b1!4m6!3m5!8m2!3d19.2031!4d72.8221")).toEqual({ lat: 19.2031, lng: 72.8221 });
    expect(parseCoordinates("https://maps.google.com/?q=19.18,72.83")).toEqual({ lat: 19.18, lng: 72.83 });
    expect(parseCoordinates("https://www.google.com/maps/search/?api=1&query=19.18%2C72.83")).toEqual({ lat: 19.18, lng: 72.83 });
    expect(parseCoordinates("https://www.openstreetmap.org/?mlat=19.1&mlon=72.8#map=18/19.1/72.8")).toEqual({ lat: 19.1, lng: 72.8 });
    expect(parseCoordinates("https://www.openstreetmap.org/#map=18/19.15/72.85")).toEqual({ lat: 19.15, lng: 72.85 });
  });
  it("rejects junk", () => {
    expect(parseCoordinates("")).toBeNull();
    expect(parseCoordinates("Malad West")).toBeNull();
    expect(parseCoordinates("190, 72")).toBeNull();
    expect(parseCoordinates("https://maps.app.goo.gl/abc")).toBeNull();
  });
});

describe("fallback with a known Mumbai pincode", () => {
  it("names the suburb from the pincode instead of the registry taluka", () => {
    expect(formatProjectAddress({ taluka: "Borivali", district: "Mumbai Suburban", pincode: "400064" })).toBe("Malad West, Mumbai 400064");
    expect(formatProjectAddress({ taluka: "Borivali", district: "Mumbai Suburban", pincode: "400066" })).toBe("Borivali East, Mumbai 400066");
  });
});
