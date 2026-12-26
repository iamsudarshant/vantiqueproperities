import { describe, expect, it } from "vitest";
import { isDistinctiveToken, isRegisteredEntity, promoterFirstToken, seedPlan, suggestBrands, type BrandProject, type BrandPromoter } from "./brands";

const P = (id: number, legalName: string, brandGroupId: number | null = null): BrandPromoter => ({ id, legalName, groupId: brandGroupId, brandGroupId });
const proj = (developerId: number, ...names: string[]): BrandProject[] => names.map((name) => ({ developerId, name }));

describe("tokens", () => {
  it("takes the first word after M/S and THE", () => {
    expect(promoterFirstToken("M/S. MARATHON REALTY PVT LTD")).toBe("MARATHON");
    expect(promoterFirstToken("The Godrej Properties Ltd")).toBe("GODREJ");
  });
  it("rejects generic, short and devotional words", () => {
    for (const t of ["SHREE", "SAI", "OM", "NEW", "STAR", "RAJ", "ABC", "SHAH", "NORTH", "SEVEN", "1234", "MORYA", null]) expect(isDistinctiveToken(t)).toBe(false);
    for (const t of ["MARATHON", "PIRAMAL", "LODHA", "KALPATARU", "RUSTOMJEE"]) expect(isDistinctiveToken(t)).toBe(true);
  });
  it("recognises companies and LLPs only", () => {
    expect(isRegisteredEntity("MARATHON REALTY PVT LTD")).toBe(true);
    expect(isRegisteredEntity("Kalpataru Property Ventures LLP")).toBe(true);
    expect(isRegisteredEntity("KALPATARU ENTERPRISES")).toBe(false);
  });
});

describe("suggestBrands", () => {
  const promoters = [
    P(421, "MARATHON REALTY PVT LTD"), P(5059, "MARATHON NEXTGEN REALTY LTD"), P(7884, "MARATHON NEXTEGEN REALTY LTD"),
    P(8215, "SANVO RESORTS PVT. LTD."), P(5437, "NEXZONE ENERGY UTILITES LLP"),
    P(1028, "Piramal Sunteck Realty Pvt. Ltd."), P(4598, "PRL Developers Private Limited"), P(7450, "Glider Buildcon Realtors Private Limited"),
    P(1, "SHREE SAI DEVELOPERS"), P(2, "SHREE GANESH BUILDERS PVT LTD"),
    P(10, "KALPATARU ENTERPRISES"), P(11, "Kalpataru Ventures"),
    P(20, "UNRELATED HOMES PRIVATE LIMITED"), P(21, "SKYLINE BUILDERS PVT LTD"), P(22, "SKYLINE REALTY PVT LTD"),
  ];
  const projects = [
    ...proj(421, "MARATHON FUTUREX 2", "MARATHON FUTUREX 3"), ...proj(5059, "MARATHON NEOSQUARE A"), ...proj(7884, "MARATHON FUTUREX 1"),
    ...proj(8215, "MARATHON NEXZONE A", "MARATHON NEXZONE B", "MARATHON NEXZONE C"), ...proj(5437, "MARATHON NEXZONE UTILITY"),
    ...proj(1028, "Signia Waterfront"), ...proj(4598, "Piramal Revanta - Tower 1", "Piramal Revanta - Tower 2"),
    ...proj(7450, "Piramal Aranya - Wing A", "Piramal Aranya - Wing B"),
    ...proj(20, "Marathon Heights", "Green Acres", "Blue Bells"),
    ...proj(21, "Skyline Heights", "Skyline Towers"), ...proj(22, "Skyline Palms", "Skyline Oasis"),
  ];
  const sugs = suggestBrands(promoters, projects);
  const byId = (id: string) => sugs.find((s) => s.id === id);

  it("groups promoters sharing a distinctive first word; registered ones that market the brand are clear", () => {
    const s = byId("name_token:MARATHON")!;
    expect(s.members.map((m) => m.developerId).sort()).toEqual([421, 5059, 7884]);
    expect(s.members.every((m) => m.clear)).toBe(true);
  });

  it("finds SPVs whose projects carry the brand", () => {
    const s = byId("project_brand:MARATHON")!;
    const sanvo = s.members.find((m) => m.developerId === 8215)!;
    expect(sanvo.clear).toBe(true);
    // a single project is a suggestion only, never a clear case
    expect(s.members.find((m) => m.developerId === 5437)?.clear).toBe(false);
    // a promoter that used the word for 1 of 3 projects is not clear
    expect(s.members.find((m) => m.developerId === 20)?.clear).toBe(false);
  });

  it("links Piramal SPVs through project names when a promoter named Piramal exists", () => {
    const s = byId("project_brand:PIRAMAL")!;
    expect(s.members.filter((m) => m.clear).map((m) => m.developerId).sort()).toEqual([4598, 7450]);
    // only one promoter is named Piramal: no name-token suggestion
    expect(byId("name_token:PIRAMAL")).toBeUndefined();
  });

  it("never suggests stop words, and firms are never clear", () => {
    expect(sugs.some((s) => s.token === "SHREE" || s.token === "SAI")).toBe(false);
    expect(sugs.some((s) => s.token === "SKYLINE")).toBe(false);
    const k = byId("name_token:KALPATARU")!;
    expect(k.members.every((m) => !m.clear)).toBe(true);
  });

  it("does not re-suggest promoters already in the brand's group", () => {
    const again = suggestBrands(promoters.map((p) => ([421, 5059, 7884].includes(p.id) ? { ...p, brandGroupId: 99, groupId: 99 } : p)), projects);
    expect(again.find((s) => s.id === "name_token:MARATHON")).toBeUndefined();
  });

  it("uses shared directors as suggestions only", () => {
    const s = suggestBrands(promoters, projects, [{ developerId: 20, din: "01234567" }, { developerId: 4598, din: "01234567" }]);
    const d = s.find((x) => x.kind === "shared_director")!;
    expect(d.members.map((m) => m.developerId).sort()).toEqual([20, 4598]);
    expect(d.members.every((m) => !m.clear)).toBe(true);
  });

  it("seedPlan takes clear members once, name-token links first", () => {
    const plan = seedPlan(sugs);
    const ids = plan.map((p) => p.developerId).sort((a, b) => a - b);
    expect(ids).toEqual([421, 4598, 5059, 7450, 7884, 8215]);
    expect(plan.find((p) => p.developerId === 7450)?.token).toBe("PIRAMAL");
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("suggestBrands after linking", () => {
  it("does not re-suggest SPVs already linked to a brand", () => {
    const promoters = [P(1028, "Piramal Sunteck Realty Pvt. Ltd."), P(4598, "PRL Developers Private Limited", 7), P(7450, "Glider Buildcon Realtors Private Limited", 7)];
    const projects = [...proj(4598, "Piramal Revanta 1", "Piramal Revanta 2"), ...proj(7450, "Piramal Aranya A", "Piramal Aranya B")];
    expect(suggestBrands(promoters, projects).find((s) => s.id === "project_brand:PIRAMAL")).toBeUndefined();
  });
});
