import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LegalSectionView, recordSentence } from "@/components/profile/LegalSection";
import type { LegalSummary, PublicLegalRecord } from "./store";

const base: PublicLegalRecord = {
  id: 1, forum: "ibbi", sourceCode: "ibbi_public_announcements", caseNo: "IBBI public announcement 2026-11-12", caseType: "CIRP public announcement",
  status: "CIRP", summary: null, filingDate: null, orderDate: "2026-11-12", sourceUrl: "https://ibbi.gov.in/uploads/announcement/x.pdf", fetchedAt: "2026-11-17",
  entryKind: "automated", basis: "legal_name", reraId: null, developerId: 7, developerName: "ABC Realty Private Limited",
};

const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

describe("recordSentence (neutral, factual)", () => {
  it("IBBI announcement", () => {
    expect(recordSentence(base)).toBe("Listed in IBBI public announcement (CIRP), 12 Nov 2026");
  });
  it("IBBI claims list", () => {
    expect(recordSentence({ ...base, sourceCode: "ibbi_claims", caseType: "Listed as under Liquidation (IBBI claims list)", status: "Liquidation", orderDate: "2026-11-16" }))
      .toBe("Listed on the IBBI claims list as under Liquidation (claims list updated 16 Nov 2026)");
  });
  it("NCLT order with its case number", () => {
    expect(recordSentence({ ...base, forum: "nclt", sourceCode: "ibbi_nclt_orders", caseNo: "CP(IB) 771/(MB)2025", caseType: "NCLT order: Admission - Final Order", orderDate: "2026-11-06" }))
      .toBe("NCLT order published by IBBI: Admission - Final Order, 6 Nov 2026 (case CP(IB) 771/(MB)2025)");
  });
  it("manual case", () => {
    expect(recordSentence({ ...base, forum: "maharera_complaint", sourceCode: "maharera_complaints", entryKind: "manual", caseNo: "CC006000000123456", caseType: "Complaint", status: "Disposed", filingDate: "2024-01-05", orderDate: null, basis: "manual" }))
      .toBe("MahaRERA complaint: case CC006000000123456 (Complaint); status as recorded: Disposed; filed 5 Jan 2024");
  });
});

describe("LegalSectionView", () => {
  const checked = [
    { code: "ibbi_public_announcements", name: "IBBI public announcements", checkedAt: "2026-11-17" },
    { code: "ibbi_claims", name: "IBBI claims list", checkedAt: "2026-11-17" },
  ];
  const summary = (records: PublicLegalRecord[], c = checked): LegalSummary => ({
    records, checked: c, notAutomated: ["eCourts (district courts)", "Bombay High Court"], lastChecked: c.length ? "2026-11-17" : null,
  });

  it("lists records with a source link and the promoter it is about", () => {
    const html = renderToStaticMarkup(createElement(LegalSectionView, { summary: summary([base]), scope: "project" }));
    const t = text(html);
    expect(t).toContain("Listed in IBBI public announcement (CIRP), 12 Nov 2026 · source");
    expect(t).toContain("About the promoter ABC Realty Private Limited; matched by exact company name");
    expect(html).toContain('href="https://ibbi.gov.in/uploads/announcement/x.pdf"');
    expect(t).toContain("Last checked 17 Nov 2026; sources checked: IBBI public announcements and IBBI claims list.");
  });

  it("says 'No records found in … as of …' and never 'clean'", () => {
    const t = text(renderToStaticMarkup(createElement(LegalSectionView, { summary: summary([]), scope: "developer" })));
    expect(t).toContain("No records found in IBBI public announcements and IBBI claims list as of 17 Nov 2026.");
    expect(t).toContain("Not checked automatically (CAPTCHA, login, licence or no public list): eCourts (district courts) and Bombay High Court");
    expect(t.toLowerCase()).not.toMatch(/\bclean\b|no litigation|no cases exist/);
  });

  it("says 'Not yet checked' when nothing was screened", () => {
    const t = text(renderToStaticMarkup(createElement(LegalSectionView, { summary: summary([], []), scope: "project" })));
    expect(t).toContain("Not yet checked against insolvency or court records.");
    expect(t).toContain("Sources checked: none yet.");
  });
});
