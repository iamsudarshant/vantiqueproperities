import { describe, expect, it } from "vitest";
import { decodeEntities, extractJsonLd, extractPage, findConfigurations, findPrices, findReraIds, htmlToText, parseJsonLdBlocks, titleHead } from "./extract";

describe("findReraIds", () => {
  it("finds old and new format IDs and de-duplicates", () => {
    expect(findReraIds("MahaRERA No. P51800028086 | P51800028086 and PR1234567890123")).toEqual(["P51800028086", "PR1234567890123"]);
    expect(findReraIds("PM1234567890123, PC1234567890123, PP1234567890123")).toHaveLength(3);
  });
  it("rejects IDs embedded in longer tokens or with the wrong length", () => {
    expect(findReraIds("XP51800028086 P518000280861 P5180002808 PX1234567890123")).toEqual([]);
  });
  it("is case-insensitive", () => {
    expect(findReraIds("rera: p51700078831")).toEqual(["P51700078831"]);
  });
});

describe("findPrices", () => {
  it("parses lakh and crore with units", () => {
    expect(findPrices("Starting ₹ 85 Lakh onwards")[0]).toMatchObject({ min: 8_500_000, max: null });
    expect(findPrices("₹1.25 Cr")[0]).toMatchObject({ min: 12_500_000, max: null });
    expect(findPrices("Rs. 2.1 Crores")[0]).toMatchObject({ min: 21_000_000 });
    expect(findPrices("INR 90 L*")[0]).toMatchObject({ min: 9_000_000 });
  });
  it("parses ranges, including mixed units and a unit only on the upper bound", () => {
    expect(findPrices("₹ 95 L - 1.2 Cr")[0]).toMatchObject({ min: 9_500_000, max: 12_000_000 });
    expect(findPrices("₹ 1.2 - 1.5 Cr")[0]).toMatchObject({ min: 12_000_000, max: 15_000_000 });
    expect(findPrices("₹ 2.1 Cr to ₹ 2.6 Cr")[0]).toMatchObject({ min: 21_000_000, max: 26_000_000 });
  });
  it("ignores amounts without a lakh/crore unit, implausible values and words starting with l", () => {
    expect(findPrices("Booking amount ₹ 50,000")).toEqual([]);
    expect(findPrices("₹ 2 lifts per tower")).toEqual([]);
    expect(findPrices("₹ 1 L")).toEqual([]); // below ₹5 L
    expect(findPrices("₹ 900 Cr turnover")).toEqual([]); // above ₹500 Cr
  });
  it("drops an inverted range", () => {
    expect(findPrices("₹ 2 Cr - 1 Cr")).toEqual([]);
  });
});

describe("findConfigurations", () => {
  it("reads BHK + carpet area + price from one row", () => {
    const [c] = findConfigurations("2 BHK | RERA Carpet 650 sq.ft. | ₹ 1.25 Cr*");
    expect(c.value).toEqual({ label: "2 BHK", bedrooms: 2, carpetSqftMin: 650, carpetSqftMax: null, priceMinInr: 12_500_000, priceMaxInr: null });
    expect(c.evidence).toBe("2 BHK | RERA Carpet 650 sq.ft. | ₹ 1.25 Cr");
  });
  it("reads a carpet range and separates rows at the next BHK", () => {
    const cs = findConfigurations("2 BHK Carpet area 640 - 702 sqft ₹ 1.1 Cr\n3 BHK Carpet area 1,050 sq ft ₹ 1.9 Cr");
    expect(cs.map((c) => c.value)).toEqual([
      { label: "2 BHK", bedrooms: 2, carpetSqftMin: 640, carpetSqftMax: 702, priceMinInr: 11_000_000, priceMaxInr: null },
      { label: "3 BHK", bedrooms: 3, carpetSqftMin: 1050, carpetSqftMax: null, priceMinInr: 19_000_000, priceMaxInr: null },
    ]);
  });
  it("does NOT store a built-up / saleable area as carpet", () => {
    const [c] = findConfigurations("3 BHK Saleable area 1450 sq ft");
    expect(c.value.carpetSqftMin).toBeNull();
  });
  it("turns '2 & 3 BHK' into label-only configurations", () => {
    const cs = findConfigurations("Luxurious 2 & 3 BHK homes");
    expect(cs.map((c) => c.value.label)).toEqual(["2 BHK", "3 BHK"]);
    expect(cs.every((c) => c.value.carpetSqftMin == null && c.value.priceMinInr == null)).toBe(true);
  });
  it("supports 2.5 BHK and ignores absurd bedroom counts", () => {
    expect(findConfigurations("2.5 BHK carpet 820 sq ft")[0].value).toMatchObject({ label: "2.5 BHK", bedrooms: 2.5, carpetSqftMin: 820 });
    expect(findConfigurations("9 BHK")).toEqual([]);
  });
});

describe("htmlToText / entities", () => {
  it("drops scripts and styles, keeps cell separators and decodes entities", () => {
    const t = htmlToText("<style>.a{}</style><script>var x='2 BHK'</script><table><tr><td>2&nbsp;BHK</td><td>&#8377; 1.2 Cr</td></tr></table>");
    expect(t).toBe("2 BHK | ₹ 1.2 Cr |");
  });
  it("decodes hex and named entities", () => {
    expect(decodeEntities("&#x20B9; 5 &amp; &rsquo;")).toBe("₹ 5 & ’");
  });
});

describe("titleHead", () => {
  it("keeps the first segment", () => {
    expect(titleHead("Oberoi Esquire | 3 BHK in Goregaon")).toBe("Oberoi Esquire");
    expect(titleHead("Run-way Heights - Thane")).toBe("Run-way Heights");
  });
});

describe("JSON-LD", () => {
  const ld = (o: unknown) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`;

  it("reads address, geo and offers from a Residence", () => {
    const html = ld({
      "@context": "https://schema.org",
      "@type": "ApartmentComplex",
      name: "Skyline Towers",
      address: { "@type": "PostalAddress", streetAddress: "Plot 5, LBS Marg", addressLocality: "Thane West", addressRegion: "Maharashtra", postalCode: "400601" },
      geo: { "@type": "GeoCoordinates", latitude: "19.2183", longitude: 72.9781 },
      offers: { "@type": "AggregateOffer", lowPrice: 9500000, highPrice: "18500000", priceCurrency: "INR" },
    });
    const r = extractJsonLd(parseJsonLdBlocks(html));
    expect(r.names).toEqual(["Skyline Towers"]);
    expect(r.facts.map((f) => [f.kind, f.value])).toEqual([
      ["address", { address: "Plot 5, LBS Marg, Thane West, Maharashtra, 400601", postalCode: "400601" }],
      ["location", { lat: 19.2183, lng: 72.9781 }],
      ["price", { priceMinInr: 9_500_000, priceMaxInr: 18_500_000 }],
    ]);
    expect(r.facts[0].evidence).toContain("LBS Marg");
  });

  it("handles @graph, arrays and RealEstateListing", () => {
    const html = ld({ "@graph": [{ "@type": "Organization", name: "Dev Corp", address: { "@type": "PostalAddress", streetAddress: "HQ, Nariman Point", postalCode: "400021" } }, { "@type": ["RealEstateListing"], name: "Bay View", address: "Sector 12, Kharghar, Navi Mumbai 410210" }] });
    const r = extractJsonLd(parseJsonLdBlocks(html));
    expect(r.names).toEqual(["Bay View"]);
    // The Organization (corporate office) address is NOT taken as a project address.
    expect(r.facts).toEqual([{ kind: "address", value: { address: "Sector 12, Kharghar, Navi Mumbai 410210", postalCode: "410210" }, evidence: expect.any(String), via: "jsonld" }]);
  });

  it("drops geo outside MMR, non-INR offers and malformed JSON", () => {
    const html =
      ld({ "@type": "Residence", name: "Pune One", geo: { latitude: 18.52, longitude: 73.85 + 0.5 }, offers: { price: 9000000, priceCurrency: "USD" } }) +
      '<script type="application/ld+json">{ not json </script>';
    const r = extractJsonLd(parseJsonLdBlocks(html));
    expect(r.facts).toEqual([]);
  });

  it("treats several named projects on one page as ambiguous (no address/geo/price)", () => {
    const html = ld([
      { "@type": "Residence", name: "A Tower", address: "Plot 1, Sector 5, Vashi, Navi Mumbai" },
      { "@type": "Residence", name: "B Tower", address: "Plot 2, Sector 9, Nerul, Navi Mumbai" },
    ]);
    expect(extractJsonLd(parseJsonLdBlocks(html)).facts).toEqual([]);
  });
});

describe("extractPage", () => {
  const html = `<!doctype html><html><head><title>Skyline Towers | Thane</title>
    <meta property="og:title" content="Skyline Towers &ndash; 2 &amp; 3 BHK">
    <script type="application/ld+json">{"@type":"Residence","name":"Skyline Towers","address":{"@type":"PostalAddress","streetAddress":"Plot 5, LBS Marg","addressLocality":"Thane West","postalCode":"400601"}}</script>
    </head><body><nav><a href="/projects">Projects</a></nav>
    <h1>Skyline <em>Towers</em></h1>
    <p>Experience luxury living like never before.</p>
    <table><tr><td>2 BHK</td><td>Carpet 650 sq ft</td><td>&#8377; 1.25 Cr</td></tr>
    <tr><td>3 BHK</td><td>Carpet 980 sq ft</td><td>&#8377; 1.85 Cr onwards</td></tr></table>
    <p>Prices start at ₹ 1.2 Cr (all inclusive)</p>
    <footer>MahaRERA Registration No.: P51700012345 | maharera.maharashtra.gov.in</footer></body></html>`;

  it("collects RERA IDs (with evidence), names and facts; ignores marketing copy", () => {
    const p = extractPage(html, "https://dev.example/projects/skyline");
    expect(p.reraIds).toEqual(["P51700012345"]);
    expect(p.reraEvidence.P51700012345).toContain("MahaRERA Registration No.: P51700012345");
    expect(p.names).toEqual(["Skyline Towers"]);
    const kinds = p.facts.map((f) => f.kind);
    expect(kinds).toEqual(["address", "configuration", "configuration", "price"]);
    expect(p.facts[1].value).toMatchObject({ label: "2 BHK", carpetSqftMin: 650, priceMinInr: 12_500_000 });
    expect(p.facts[3]).toMatchObject({ kind: "price", value: { priceMinInr: 12_000_000, priceMaxInr: null } });
    expect(JSON.stringify(p.facts)).not.toContain("luxury");
  });
});
