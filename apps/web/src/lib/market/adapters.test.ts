import { describe, expect, it } from "vitest";
import { extractHousiey, extractMpe, hasMarketFacts, isHousieyProjectUrl, isMpeProjectUrl } from "./adapters";

const ld = (o: unknown) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`;

// Minimal fixtures shaped like the live pages seen on 2026-11-17 (structure only; values are test data).
const HOUSIEY = `<html><head>${ld({
  "@context": "https://schema.org", "@type": "RealEstateListing", name: "Test Heights Bhayandar East",
  address: { "@type": "PostalAddress", addressLocality: "Bhayandar East", addressRegion: "Maharashtra" },
  floorSize: { "@type": "QuantitativeValue", minValue: 411, maxValue: 710, unitCode: "FTK" },
  numberOfRooms: "2BHK,1BHK",
  offers: { "@type": "AggregateOffer", priceCurrency: "INR", lowPrice: "12200000", highPrice: "15200000" },
  additionalProperty: [
    { "@type": "PropertyValue", name: "RERA Number", value: "P51700051409" },
    { "@type": "PropertyValue", name: "Target Possession", value: "01 June 2027" },
    { "@type": "PropertyValue", name: "RERA Possession", value: "01 December 2027" },
  ],
  brand: { "@type": "Brand", name: "Test Group" },
})}${ld({
  "@context": "https://schema.org", "@type": "FAQPage", mainEntity: [
    { "@type": "Question", name: "What is the carpet area of a 1BHK in Test Heights?", acceptedAnswer: { "@type": "Answer", text: "In Test Heights, the 1BHK units are available in the following carpet area options:• 411 sq. ft.Each configuration may differ." } },
    { "@type": "Question", name: "What is the carpet area of a 2BHK in Test Heights?", acceptedAnswer: { "@type": "Answer", text: "Options:• 575 sq. ft.• 634 sq. ft.• 710 sq. ft.Each configuration may differ." } },
    { "@type": "Question", name: "What is the all-inclusive price of a 2BHK in Test Heights?", acceptedAnswer: { "@type": "Answer", text: "Starts from ₹1.13 Cr.\n\n• 575 sq. ft. – ₹1.13 Cr (all-inclusive)• 710 sq. ft. – ₹1.52 Cr (all-inclusive)The price includes stamp duty." } },
    { "@type": "Question", name: "Can I visit the sample flat?", acceptedAnswer: { "@type": "Answer", text: "Yes." } },
  ],
})}</head><body><img src="/hero.jpg"></body></html>`;

const MPE = (desc: string, extra: Record<string, unknown> = {}) => `<html><head>${ld({
  "@context": "https://schema.org", "@type": "ApartmentComplex", name: "Test Tower",
  description: desc,
  image: "https://www.mumbaipropertyexchange.com/img/projects/1/main.webp",
  address: { "@type": "PostalAddress", addressLocality: "Andheri West", postalCode: "400053" },
  accommodationFloorPlan: [
    { "@type": "FloorPlan", name: "Test Tower 2 BHK", numberOfBedrooms: 2, floorSize: { "@type": "QuantitativeValue", minValue: 645, maxValue: 711, unitCode: "FTK" } },
    { "@type": "FloorPlan", name: "Test Tower 3 BHK", numberOfBedrooms: 3, floorSize: { "@type": "QuantitativeValue", minValue: 984, maxValue: 999, unitCode: "FTK" } },
    { "@type": "FloorPlan", name: "Test Tower Shop", floorSize: { "@type": "QuantitativeValue", minValue: 153, unitCode: "FTK" } },
  ],
  additionalProperty: [
    { "@type": "PropertyValue", name: "MahaRERA", value: "P51800012345" },
    { "@type": "PropertyValue", name: "Possession", value: "Dec 2030" },
  ],
  ...extra,
})}</head><body></body></html>`;

describe("Housiey adapter", () => {
  it("recognises project URLs only under /projects/", () => {
    expect(isHousieyProjectUrl("https://housiey.com/projects/test-heights")).toBe(true);
    expect(isHousieyProjectUrl("https://www.housiey.com/projects/test-heights")).toBe(true);
    expect(isHousieyProjectUrl("https://housiey.com/project/test-heights")).toBe(false); // robots.txt: Disallow /project/
    expect(isHousieyProjectUrl("https://housiey.com/builders/test")).toBe(false);
    expect(isHousieyProjectUrl("https://evil.example/projects/x")).toBe(false);
  });

  it("extracts RERA, price range, carpet range, possession (RERA date first) and per-BHK configs", () => {
    const e = extractHousiey(HOUSIEY, "https://housiey.com/projects/test-heights")!;
    expect(e.reraIds).toEqual(["P51700051409"]);
    expect(e.name).toBe("Test Heights");
    expect(e.developer).toBe("Test Group");
    expect(e.locality).toBe("Bhayandar East");
    expect([e.priceMin, e.priceMax]).toEqual([12_200_000, 15_200_000]);
    expect(e.priceBasis).toBe("all_inclusive");
    expect([e.carpetMinSqft, e.carpetMaxSqft]).toEqual([411, 710]);
    expect(e.possession).toBe("2027-12");
    expect(e.configs).toEqual([
      { label: "1 BHK", bedrooms: 1, carpetMinSqft: 411, carpetMaxSqft: null, priceMin: null, priceMax: null },
      { label: "2 BHK", bedrooms: 2, carpetMinSqft: 575, carpetMaxSqft: 710, priceMin: 11_300_000, priceMax: 15_200_000 },
    ]);
    expect(e.evidence.every((x) => x.length <= 200)).toBe(true);
    expect(hasMarketFacts(e)).toBe(true);
  });

  it("returns null for a page without a RealEstateListing", () => {
    expect(extractHousiey("<html><body><h1>Blog</h1></body></html>", "https://housiey.com/projects/x")).toBeNull();
  });

  it("ignores malformed JSON-LD instead of guessing", () => {
    expect(extractHousiey(`<script type="application/ld+json">{"@type": "RealEstateListing", name: }</script>`, "https://housiey.com/projects/x")).toBeNull();
  });
});

describe("Mumbai Property Exchange adapter", () => {
  it("recognises project URLs", () => {
    expect(isMpeProjectUrl("https://www.mumbaipropertyexchange.com/project/test-tower-andheri-west/34031")).toBe(true);
    expect(isMpeProjectUrl("https://www.mumbaipropertyexchange.com/projects-in-powai")).toBe(false);
    expect(isMpeProjectUrl("https://www.mumbaipropertyexchange.com/images/x.webp")).toBe(false);
  });

  it("extracts the stated price with its date, floor plans (homes only) and possession", () => {
    const e = extractMpe(
      MPE("Test Tower is a residential project by Test Group on New Link Road, Andheri West, Mumbai. It is registered with MahaRERA under P51800012345. It offers 2 & 3 BHK homes with carpet areas of 645–999 sq ft, priced ₹2.48 Cr as on 13 Nov 2026 (indicative). The quoted rate is about ₹38,500 per sq ft."),
      "https://www.mumbaipropertyexchange.com/project/test-tower-andheri-west/1",
    )!;
    expect(e.reraIds).toEqual(["P51800012345"]);
    expect(e.developer).toBe("Test Group");
    expect(e.pincode).toBe("400053");
    expect([e.priceMin, e.priceMax, e.priceAsOf]).toEqual([24_800_000, null, "2026-11-13"]);
    expect([e.carpetMinSqft, e.carpetMaxSqft]).toEqual([645, 999]);
    expect(e.possession).toBe("2030-12");
    expect(e.configs.map((c) => c.label)).toEqual(["2 BHK", "3 BHK"]);
    // Owner permission 2026-12-17: the project's own photo is kept (in extra, not in the market facts).
    expect(e.extra?.images).toEqual(["https://www.mumbaipropertyexchange.com/img/projects/1/main.webp"]);
  });

  it("extracts coordinates, street address, units, amenities and only the project's own media", () => {
    const html = MPE("Test Tower is a residential project by Test Group in Walkeshwar.", {
      geo: { "@type": "GeoCoordinates", latitude: 18.9470414433556, longitude: 72.79629796743393 },
      numberOfAccommodationUnits: { "@type": "QuantitativeValue", value: 8 },
      amenityFeature: [{ "@type": "LocationFeatureSpecification", name: "Water Supply", value: true }, { "@type": "LocationFeatureSpecification", name: "Gym", value: false }],
      accommodationFloorPlan: [{ "@type": "FloorPlan", name: "plan 1", layoutImage: "https://www.mumbaipropertyexchange.com/img/projects/1/floor.webp" }],
    }).replace("</head>", `${"<"}script type="application/ld+json">${JSON.stringify({ "@type": "ApartmentComplex", name: "Test Tower", address: { "@type": "PostalAddress", streetAddress: "Teen Batti, Malabar Hill" } })}${"<"}/script></head>`)
      .replace("<body></body>", `<body>
        <img src="/img/projects/1/main_thumb.webp"><img src="/img/projects/1/gallery/2.jpg">
        <video class="vid" src="https://www.mumbaipropertyexchange.com/img/projects/1/videos/walk.mp4#t=0.5"></video>
        <button class="vid" data-yt="dQw4w9WgXcQ"></button><a href="/img/projects/1/brochure.pdf">Brochure</a>
        <img src="/img/projects/2/main.webp"><img src="/img/news/x.png"><img src="https://evil.example/img/projects/1/a.jpg">
      </body>`);
    const x = extractMpe(html, "https://www.mumbaipropertyexchange.com/project/test-tower/1")!.extra!;
    expect([x.lat, x.lng]).toEqual([18.947041, 72.796298]);
    expect(x.streetAddress).toBe("Teen Batti, Malabar Hill");
    expect(x.units).toBe(8);
    expect(x.amenities).toEqual(["Water Supply"]);
    expect(x.images).toEqual(["https://www.mumbaipropertyexchange.com/img/projects/1/main.webp", "https://www.mumbaipropertyexchange.com/img/projects/1/gallery/2.jpg"]);
    expect(x.floorPlans).toEqual(["https://www.mumbaipropertyexchange.com/img/projects/1/floor.webp"]);
    expect(x.videos).toEqual(["https://www.mumbaipropertyexchange.com/img/projects/1/videos/walk.mp4"]);
    expect(x.youtube).toEqual(["dQw4w9WgXcQ"]);
    expect(x.documents).toEqual(["https://www.mumbaipropertyexchange.com/img/projects/1/brochure.pdf"]);
  });

  it("drops coordinates outside MMR", () => {
    const x = extractMpe(MPE("x", { geo: { latitude: 28.6, longitude: 77.2 } }), "https://www.mumbaipropertyexchange.com/project/a/1")!.extra!;
    expect([x.lat, x.lng]).toEqual([null, null]);
  });

  it("takes no price from a sold-out project (rentals and resale asks are not a project price)", () => {
    const e = extractMpe(
      MPE("Heritage is a residential project by Test Constructions in Powai. Heritage is sold out by the developer — rentals from ₹1.65 Lakh a month. Priced ₹4.2 Cr as on 1 Nov 2026."),
      "https://www.mumbaipropertyexchange.com/project/heritage/2",
    )!;
    expect(e.priceMin).toBeNull();
    expect(e.priceOnRequest).toBe(false);
  });

  it("prefers structured offers when present", () => {
    const e = extractMpe(MPE("A project by X in Y.", { offers: { "@type": "AggregateOffer", priceCurrency: "INR", lowPrice: 9_000_000, highPrice: 14_000_000 } }), "https://www.mumbaipropertyexchange.com/project/a/3")!;
    expect([e.priceMin, e.priceMax]).toEqual([9_000_000, 14_000_000]);
  });
});
