import { describe, expect, it } from "vitest";
import { evidenceJson, resolveEntities, type PromoterInput } from "./cluster";

const P = (id: number, legalName: string, extra: Partial<PromoterInput> = {}): PromoterInput => ({ id, legalName, ...extra });

describe("resolveEntities", () => {
  it("groups spelling variants of one legal entity and leaves singletons alone", () => {
    const r = resolveEntities([
      P(1, "XYZ PVT LTD", { projects: 1 }),
      P(2, "XYZ PRIVATE LIMITED", { projects: 3 }),
      P(3, "M/s. XYZ Pvt. Ltd."),
      P(4, "ABC DEVELOPERS"),
    ]);
    expect(r.stats.legalEntities).toBe(2);
    expect(r.groups).toHaveLength(1);
    const g = r.groups[0];
    expect(g.kind).toBe("legal_entity");
    expect(g.memberIds).toEqual([1, 2, 3]);
    expect(g.representativeId).toBe(2); // most projects
    expect(g.name).toBe("XYZ PRIVATE LIMITED");
    expect(g.evidence.map((e) => e.type)).toEqual(["exact_normalised_name"]);
    expect(g.confidence).toBe(0.95);
    expect(r.entityKeyOf(1)).toBe(r.entityKeyOf(3));
    expect(r.entityKeyOf(4)).not.toBe(r.entityKeyOf(1));
  });

  it("gives unregistered firm names a lower confidence", () => {
    const r = resolveEntities([P(1, "Sai Builders & Developers"), P(2, "SAI BUILDERS AND DEVELOPERS")]);
    expect(r.groups[0].confidence).toBe(0.6);
  });

  it("links by shared CIN (including identifier claims) and by full PAN only", () => {
    const r = resolveEntities([
      P(1, "Montage Infra Developers Pvt Ltd", { cinOrLlpin: "U70100MH2015PTC123456" }),
      P(2, "Montage Infra Dev. Private Limited", { identifiers: [{ kind: "cin", value: "u70100mh2015ptc123456" }] }),
      P(3, "PQR Realty LLP", { pan: "AAACX1234K" }),
      P(4, "P Q R REALTY", { pan: "AAACX1234K" }),
      P(5, "Masked One", { pan: "AAACX****K" }),
      P(6, "Masked Two", { pan: "AAACX****K" }),
    ]);
    const types = r.groups.map((g) => g.evidence.map((e) => e.type));
    expect(types).toEqual([["shared_cin"], ["shared_pan"]]);
    expect(r.entityKeyOf(2)).toBe("cin:U70100MH2015PTC123456");
    expect(r.entityKeyOf(5)).not.toBe(r.entityKeyOf(6));
  });

  it("links a former name to the current row", () => {
    const r = resolveEntities([P(1, "VINAYAK HOMES PRIVATE LIMITED"), P(2, "MONTAGE HOMES PRIVATE LIMITED (FORMERLY KNOWN AS VINAYAK HOMES PVT LTD)")]);
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0].evidence[0].type).toBe("former_name");
  });

  it("forms builder groups from a shared director DIN (the spec's Sushanku example)", () => {
    const r = resolveEntities([
      P(10, "SUSHANKU REALTY PRIVATE LIMITED", { directorDins: ["01234567", "07654321"], projects: 2 }),
      P(11, "Sushanku Realty Pvt Ltd"),
      P(12, "SUSHANKU BUILDERS LTD", { directorDins: ["07654321"] }),
      P(13, "Unrelated Developers", { directorDins: ["11111111"] }),
    ]);
    expect(r.stats.legalEntities).toBe(3);
    expect(r.groups).toHaveLength(1);
    const g = r.groups[0];
    expect(g.kind).toBe("builder_group");
    expect(g.memberIds).toEqual([10, 11, 12]);
    expect(g.entityKeys).toHaveLength(2);
    expect(g.evidence.map((e) => e.type).sort()).toEqual(["exact_normalised_name", "shared_director:07654321"]);
    expect(g.confidence).toBe(0.8);
    const json = evidenceJson(g, 7);
    expect(json.kind).toBe("builder_group");
    expect(json.evidence.find((e) => e.type.startsWith("shared_director"))?.developer_ids).toEqual([10, 11, 12]);
  });

  it("ignores invalid DINs and never links on a missing value", () => {
    const r = resolveEntities([
      P(1, "A One Developers", { directorDins: ["Ankush Ashok Gupta"], registeredAddress: "" }),
      P(2, "B Two Developers", { directorDins: ["Ankush Ashok Gupta"], registeredAddress: "" }),
    ]);
    expect(r.groups).toHaveLength(0);
  });

  it("links on a shared registered address, but not on a service address shared by many", () => {
    const addr = "Office 5, Sushanku Building, S V Road, Goregaon West, Mumbai 400062";
    const r = resolveEntities([
      P(1, "Alpha Homes LLP", { registeredAddress: addr }),
      P(2, "Beta Spaces LLP", { registeredAddress: addr.toUpperCase().replace("Road", "Rd") }),
    ]);
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0].evidence[0].type).toBe("shared_address");
    expect(r.groups[0].confidence).toBe(0.7);

    const ca = "Suite 1, Big CA Firm House, Nariman Point, Mumbai 400021";
    const many = Array.from({ length: 4 }, (_, i) => P(100 + i, `Company ${"ABCD"[i]} LLP`, { registeredAddress: ca }));
    const r2 = resolveEntities(many, { maxAddressFanout: 3 });
    expect(r2.groups).toHaveLength(0);
    expect(r2.stats.skipped.address_fanout).toBe(1);
  });

  it("is deterministic regardless of input order", () => {
    const input = [P(3, "XYZ PVT LTD"), P(1, "XYZ PRIVATE LIMITED"), P(2, "Q Developers", { directorDins: ["01234567"] }), P(4, "XYZ Ltd", { directorDins: ["01234567"] })];
    const a = resolveEntities(input).groups;
    const b = resolveEntities([...input].reverse()).groups;
    expect(a.map((g) => g.memberIds)).toEqual(b.map((g) => g.memberIds));
  });
});
