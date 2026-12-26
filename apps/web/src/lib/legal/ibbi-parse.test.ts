import { describe, expect, it } from "vitest";
import {
  cellText, ibbiListUrl, isRegisteredEntityName, lastPageOf, paCaseType, parseClaims, parseIbbiDate, parseNcltOrders, parseOrderSubject,
  parsePublicAnnouncements,
} from "./ibbi-parse";

// Trimmed copies of the live markup (2026-11-17), including the commented-out address cell.
const PA_HTML = `
<table class="cols-4"><thead><tr><th>Type of PA</th><th>Date</th></tr></thead>
<tbody>
<tr>
  <td> Public Announcement of Corporate Insolvency Resolution Process </td>
  <td> 12-11-2026 </td>
  <td style="width:10%"> 20-11-2026 </td>
  <td> SAMRAT GEMS IMPEX PRIVATE LIMITED </td>
  <td> Bhagyashri Textiles Private Limited </td>
  <td> Mr. Vinit Gangwal </td>
  <!----<td>
Office Address 503, Varun Capital, Pune, Maharashtra 411005</td>---->
  <td style="text-align:center">
    <a href=https://ibbi.gov.in//uploads/announcement/3b23.jpg download><img src="/img/pdf.jpg" width="20">(300.88 KB)</a>
  </td>
  <td> </td>
</tr>
<tr>
  <td> Public Announcement of Liquidation Process </td>
  <td> 08-11-2026 </td>
  <td> 20-11-2026 </td>
  <td> M/S RKD CONSTRUCTIONS PVT LTD </td>
  <td> Mr. Some Person </td>
  <td> BISWAJEET BEDAMATTA </td>
  <td><a href=/uploads/announcement/x.pdf download>(6 MB)</a></td>
  <td></td>
</tr>
<tr>
  <td> Public Announcement of Voluntary Liquidation Process </td>
  <td> 01-11-2026 </td><td> 01-12-2026 </td>
  <td> SHANTI LIFE INDIA FOUNDATION </td><td>x</td><td>y</td><td><a href=/uploads/announcement/y.pdf>a</a></td><td></td>
</tr>
</tbody></table>
<a href="/public-announcement?page=2&amp;limit=100">2</a><a href="/public-announcement?page=151&amp;limit=100">Last</a>`;

const CLAIMS_HTML = `<table id="examples"><thead><tr><th>Corporate Debtor</th></tr></thead><tbody>
<tr> <td> <a href="/claims/version-details/U40102TN2009PTC073252" target="_blank">JEPPIAAR POWER CORPORATION PRIVATE LIMITED</a> </td>
<td>Mr. S.R. Shriraam Shekher</td> <td>Liquidation</td> </td> <td>26-03-2062</td>
<td> <a href="/claims/front-claim-details/2521" title="View"><span></span></a> </td> </tr>
<tr> <td> <a href="/claims/version-details/AAB1234" target="_blank">Glass Homes LLP</a> </td>
<td>Ms. X</td> <td>CIRP</td> </td> <td>16-11-2026</td>
<td> <a href="/claims/front-claim-details/27647" title="View"></a> </td> </tr>
</tbody></table><a href="/claims/claim-process?page=80&amp;limit=100">80</a>`;

const ORDERS_HTML = `<table class="cols-4 tb_abg reporttable"><thead><tr><th>Sr.No.</th></tr></thead><tbody>
<tr><td> 1 </td><td> 06 Nov, 2026 </td>
<td> <a href=/uploads/order/09c1.pdf download>Approval of Resolution Plan - Transport Solutions India Private Limited [I.A.(IBC)/1683 of 2026 in CP/(IB)/3650/MB/2018]&nbsp; <img src="/img/pdf.jpg" width="15">(1.32 MB)</a> </td>
<td> Approval of Resolution Plan </td></tr>
<tr><td> 2 </td><td> 06 Nov, 2026 </td>
<td> <a href=/uploads/order/aa.pdf download>In the matter of State Bank of India vs. Rajesh Sonthalia, [I.A (IB) No. 887/KB/2024]&nbsp; (2 MB)</a> </td>
<td> Admission </td></tr>
<tr><td> 3 </td><td> 05 Nov, 2026 </td>
<td> <a href=/uploads/order/bb.pdf download>In the matter of SOUVENIR DEVELOPERS (INDIA) PRIVATE LIMITED [IA(LIQ.)/40/2024 in C.P. (IB)/1197(MB)2022 ]&nbsp; (1 MB)</a> </td>
<td> Liquidation Order </td></tr>
</tbody></table><a href="/orders/nclt?page=323&amp;limit=100">323</a>`;

describe("helpers", () => {
  it("decodes cell text and drops comments", () => {
    expect(cellText("<td> A &amp; B <!-- hidden --> <b>C</b> </td>")).toBe("A & B C");
  });
  it("parses IBBI dates and rejects impossible ones", () => {
    expect(parseIbbiDate("12-11-2026")).toBe("2026-11-12");
    expect(parseIbbiDate("06 Nov, 2026")).toBe("2026-11-06");
    expect(parseIbbiDate("31-02-2026")).toBeNull();
    expect(parseIbbiDate("")).toBeNull();
  });
  it("reads the pager", () => {
    expect(lastPageOf(PA_HTML)).toBe(151);
    expect(lastPageOf("<p>no pager</p>")).toBeNull();
  });
  it("builds stable list URLs (announcements oldest-first)", () => {
    expect(ibbiListUrl("ibbi_public_announcements", 3)).toBe("https://ibbi.gov.in/public-announcement?sort=FLD_PA_ANNOUNCE_DATE&direction=asc&limit=100&page=3");
    expect(ibbiListUrl("ibbi_claims", 1)).toBe("https://ibbi.gov.in/claims/claim-process?limit=100");
  });
  it("labels announcement types", () => {
    expect(paCaseType("Public Announcement of Voluntary Liquidation Process")).toBe("Voluntary liquidation");
    expect(paCaseType("Public Announcement of Liquidation Process")).toBe("Liquidation");
  });
  it("recognises company/LLP names only", () => {
    expect(isRegisteredEntityName("RKD Constructions Pvt Ltd")).toBe(true);
    expect(isRegisteredEntityName("Glass Homes LLP")).toBe(true);
    expect(isRegisteredEntityName("Shanti Life India Foundation")).toBe(false);
    expect(isRegisteredEntityName("Rajesh Sonthalia")).toBe(false);
  });
});

describe("parsePublicAnnouncements", () => {
  const r = parsePublicAnnouncements(PA_HTML, "https://ibbi.gov.in/public-announcement?limit=100");
  it("keeps company debtors with type, dates and document; skips non-company debtors", () => {
    expect(r.rowCount).toBe(3);
    expect(r.records).toHaveLength(2);
    expect(r.skipped).toEqual([{ reason: "debtor is not a company/LLP name", text: "SHANTI LIFE INDIA FOUNDATION" }]);
    expect(r.records[0]).toMatchObject({
      source: "ibbi_public_announcements", forum: "ibbi", caseType: "CIRP public announcement", subjectName: "SAMRAT GEMS IMPEX PRIVATE LIMITED",
      nameKey: "SAMRATGEMSIMPEXPRIVATELIMITED", recordDate: "2026-11-12", lastDate: "2026-11-20", statusText: "CIRP",
      documentUrl: "https://ibbi.gov.in/uploads/announcement/3b23.jpg", applicant: "Bhagyashri Textiles Private Limited", caseNo: null,
    });
  });
  it("never keeps the commented-out address or a person's name", () => {
    const json = JSON.stringify(r.records);
    expect(json).not.toMatch(/Varun Capital|Vinit Gangwal|Some Person|BEDAMATTA/);
    expect(r.records[1]).toMatchObject({ caseType: "Liquidation public announcement", subjectName: "M/S RKD CONSTRUCTIONS PVT LTD", applicant: null });
  });
  it("gives each announcement a stable key", () => {
    const again = parsePublicAnnouncements(PA_HTML, "other");
    expect(again.records.map((x) => x.recordKey)).toEqual(r.records.map((x) => x.recordKey));
  });
});

describe("parseClaims", () => {
  const r = parseClaims(CLAIMS_HTML, "https://ibbi.gov.in/claims/claim-process?limit=100", new Date("2026-11-17T00:00:00Z"));
  it("takes the CIN/LLPIN (hyphenated or not) from the debtor link and drops impossible future dates", () => {
    expect(r.records).toHaveLength(2);
    expect(r.records[0]).toMatchObject({ cin: "U40102TN2009PTC073252", statusText: "Liquidation", recordDate: null, documentUrl: "https://ibbi.gov.in/claims/version-details/U40102TN2009PTC073252" });
    expect(r.records[1]).toMatchObject({ cin: "AAB-1234", subjectName: "Glass Homes LLP", documentUrl: "https://ibbi.gov.in/claims/version-details/AAB1234", recordDate: "2026-11-16", caseType: "Listed as under CIRP (IBBI claims list)" });
    expect(JSON.stringify(r.records)).not.toMatch(/Shriraam/);
  });
});

describe("parseNcltOrders / parseOrderSubject", () => {
  it("parses both subject shapes and the case number", () => {
    expect(parseOrderSubject("In the matter of SAMRAT GEMS IMPEX PRIVATE LIMITED [CP(IB) 771/(MB)2025]")).toEqual({
      orderType: null, debtor: "SAMRAT GEMS IMPEX PRIVATE LIMITED", caseNo: "CP(IB) 771/(MB)2025",
    });
    expect(parseOrderSubject("Approval of Resolution Plan - Tork Motors Private Limited [IA No. 73/MB/2026]")).toMatchObject({ orderType: "Approval of Resolution Plan", debtor: "Tork Motors Private Limited" });
  });
  it("rejects 'vs.' subjects (personal guarantors) and non-company names", () => {
    expect(parseOrderSubject("In the matter of HDFC Bank Limited vs. Arjun Bafna, [I.A. 4445 of 2026]")).toHaveProperty("reject");
    expect(parseOrderSubject("In the matter of Rajesh Kumar [CP 1/2026]")).toHaveProperty("reject");
    expect(parseOrderSubject("Some random text")).toHaveProperty("reject");
  });
  it("parses the order table", () => {
    const r = parseNcltOrders(ORDERS_HTML, "https://ibbi.gov.in/orders/nclt?limit=100");
    expect(r.rowCount).toBe(3);
    expect(r.records).toHaveLength(2);
    expect(r.skipped).toHaveLength(1);
    expect(r.records[0]).toMatchObject({ forum: "nclt", subjectName: "Transport Solutions India Private Limited", recordDate: "2026-11-06", statusText: "Approval of Resolution Plan", documentUrl: "https://ibbi.gov.in/uploads/order/09c1.pdf" });
    expect(r.records[1]).toMatchObject({ subjectName: "SOUVENIR DEVELOPERS (INDIA) PRIVATE LIMITED", caseNo: "IA(LIQ.)/40/2024 in C.P. (IB)/1197(MB)2022", caseType: "NCLT order: Liquidation Order" });
    expect(JSON.stringify(r.records)).not.toMatch(/Sonthalia/);
  });
});
