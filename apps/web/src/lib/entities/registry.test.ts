import { describe, expect, it } from "vitest";
import { applyMapping, createLicensedProvider, createManualProvider, licensedConfigFromEnv, toChargeStatus, toIsoDate, toRupees } from "./registry";

describe("coercion", () => {
  it("dates", () => {
    expect(toIsoDate("2015-04-01")).toBe("2015-04-01");
    expect(toIsoDate("2015-04-01T00:00:00Z")).toBe("2015-04-01");
    expect(toIsoDate("01/04/2015")).toBe("2015-04-01");
    expect(toIsoDate("1-4-2015")).toBe("2015-04-01");
    expect(toIsoDate("31/02/2015")).toBeNull();
    expect(toIsoDate("soon")).toBeNull();
    expect(toIsoDate(null)).toBeNull();
  });
  it("amounts and charge status", () => {
    expect(toRupees("1,00,000")).toBe(100000);
    expect(toRupees("₹ 5,00,000.40")).toBe(500000);
    expect(toRupees(2500.6)).toBe(2501);
    expect(toRupees("n/a")).toBeNull();
    expect(toChargeStatus("Open")).toBe("open");
    expect(toChargeStatus("SATISFIED")).toBe("satisfied");
    expect(toChargeStatus("")).toBe("unknown");
  });
});

describe("applyMapping", () => {
  const payload = {
    data: {
      company: {
        cin: "u70100mh2015ptc123456", name: "SUSHANKU REALTY PRIVATE LIMITED", doi: "12/03/2015", status: "Active", roc: "RoC-Mumbai",
        capital: { authorised: "10,00,000", paid: 100000 }, address: "Goregaon West, Mumbai 400062",
        officers: [
          { din: 1234567, full_name: "Akshat Ashok Gupta", role: "Director", from: "2015-03-12", email: "x@example.com", mobile: "9999999999", residential_address: "home" },
          { din: "07654321", full_name: "Ankush Ashok Gupta", role: "Director" },
          { din: "bad", full_name: "No DIN" },
          { din: "11111111", full_name: "call +91 98765 43210" },
        ],
        loans: [{ id: "100234", holder: "HDFC Bank Limited", amt: "5,00,00,000", on: "17/10/2025", state: "Open" }],
      },
    },
  };
  const mapping = {
    record: "data.company",
    fields: { cinOrLlpin: "cin", legalName: "name", incorporationDate: "doi", companyStatus: "status", roc: "roc", authorisedCapital: "capital.authorised", paidUpCapital: "capital.paid", registeredAddress: "address" },
    directors: { path: "officers", din: "din", name: "full_name", designation: "role", appointedOn: "from" },
    charges: { path: "loans", chargeId: "id", lender: "holder", amount: "amt", createdOn: "on", status: "state" },
  };

  it("maps a custom payload and keeps only permitted director fields", () => {
    const r = applyMapping(payload, mapping)!;
    expect(r.cinOrLlpin).toBe("U70100MH2015PTC123456");
    expect(r.incorporationDate).toBe("2015-03-12");
    expect(r.authorisedCapital).toBe(1000000);
    expect(r.paidUpCapital).toBe(100000);
    expect(r.directors).toEqual([
      { din: "01234567", name: "Akshat Ashok Gupta", designation: "Director", appointedOn: "2015-03-12", ceasedOn: null },
      { din: "07654321", name: "Ankush Ashok Gupta", designation: "Director", appointedOn: null, ceasedOn: null },
    ]);
    expect(JSON.stringify(r)).not.toMatch(/example\.com|9999999999|home/);
    expect(r.charges).toEqual([{ chargeId: "100234", lender: "HDFC Bank Limited", amount: 50000000, createdOn: "2025-10-17", status: "open" }]);
  });

  it("returns null when the mapped record path is missing, and drops an invalid CIN", () => {
    expect(applyMapping({}, mapping)).toBeNull();
    expect(applyMapping({ cin: "NOT-A-CIN" })!.cinOrLlpin).toBeNull();
  });
});

describe("licensed provider", () => {
  it("is disabled and returns blocked_auth without credentials", async () => {
    const p = createLicensedProvider(licensedConfigFromEnv({}));
    expect(p.enabled()).toBe(false);
    const r = await p.lookup({ developerId: 1, legalName: "X" });
    expect(r.status).toBe("blocked_auth");
    expect(r.errorCode).toBe("no_licensed_credentials");
  });

  it("rejects malformed mapping JSON", () => {
    expect(() => licensedConfigFromEnv({ MCA_PROVIDER_MAPPING: "{oops" })).toThrow(/MCA_PROVIDER_MAPPING/);
  });

  it("calls the configured URL with the key header and maps the response; key never in provenance", async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetchFn = async (url: string, init: { headers: Record<string, string> }) => {
      calls.push({ url, headers: init.headers });
      return { status: 200, json: async () => ({ cin: "U70100MH2015PTC123456", company_name: "X PRIVATE LIMITED", company_status: "Active" }) };
    };
    const p = createLicensedProvider({ url: "https://provider.example/api?cin={cin}&k=SECRET", key: "SECRET", authHeader: "X-Api-Key", authScheme: "", minIntervalMs: 0 }, fetchFn);
    const r = await p.lookup({ developerId: 1, legalName: "X", cinOrLlpin: "U70100MH2015PTC123456" });
    expect(calls[0].url).toContain("cin=U70100MH2015PTC123456");
    expect(calls[0].headers["X-Api-Key"]).toBe("SECRET");
    expect(r.status).toBe("done");
    expect(r.record?.companyStatus).toBe("Active");
    expect(r.provenance.extraction_method).toBe("api");
    expect(r.provenance.source_url).not.toContain("SECRET");
  });

  it("maps 401 to blocked_auth and 404 to not_found", async () => {
    const mk = (status: number) => createLicensedProvider({ url: "https://p.example/{name}", key: "k", minIntervalMs: 0 }, async () => ({ status, json: async () => ({}) }));
    expect((await mk(401).lookup({ developerId: 1, legalName: "X" })).status).toBe("blocked_auth");
    expect((await mk(404).lookup({ developerId: 1, legalName: "X" })).status).toBe("not_found");
  });
});

describe("manual provider", () => {
  it("requires a source note and tags the result as manual", async () => {
    await expect(createManualProvider({ record: {}, sourceNote: "", confidence: 0.9 }).lookup({ developerId: 1, legalName: "X" })).rejects.toThrow(/source note/);
    const r = await createManualProvider({ record: { companyStatus: "Active" }, sourceNote: "https://example.org/master-data.pdf", confidence: 0.9 }).lookup({ developerId: 1, legalName: "X" });
    expect(r.status).toBe("done");
    expect(r.provenance.extraction_method).toBe("manual");
    expect(r.provenance.source_url).toBe("https://example.org/master-data.pdf");
    expect(r.record?.directors).toEqual([]);
  });
});
