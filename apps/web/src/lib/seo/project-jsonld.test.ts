import { describe, expect, it } from "vitest";
import { serializeJsonLd } from "@/components/content/JsonLd";
import { projectJsonLd, projectMetadata, publicFaq, type PublicProjectFacts } from "./project-jsonld";

const facts: PublicProjectFacts = {
  slug: "solitaire-b-p51700000197",
  name: "Solitaire B",
  reraIds: ["P51700000197"],
  status: "ongoing",
  projectType: "residential",
  developer: "Acme Developers",
  taluka: "Thane",
  district: "Thane",
  originalCompletion: "2024-06-30",
  currentCompletion: "2026-12-31",
  registrationDate: "2017-08-01",
  updatedAt: "2026-11-20 10:15:00",
  districtSlug: "thane",
  talukaSlug: "thane-taluka",
};

const loc = { geo: { lat: 19.218331, lng: 72.978088 }, street: "Plot 7, Ghodbunder Road", postalCode: "400607", site: "https://example.test" };

type Obj = Record<string, unknown>;
const types = (ld: object[]) => ld.map((x) => (x as { "@type": string })["@type"]);

describe("projectJsonLd", () => {
  it("returns Residence, BreadcrumbList, FAQPage and WebPage", () => {
    expect(types(projectJsonLd(facts, { team: false, ...loc }))).toEqual(["Residence", "BreadcrumbList", "FAQPage", "WebPage"]);
  });

  it("drops geo, streetAddress and postalCode for the public even when they are passed", () => {
    const s = JSON.stringify(projectJsonLd(facts, { team: false, ...loc }));
    expect(s).not.toContain("geo");
    expect(s).not.toContain("GeoCoordinates");
    expect(s).not.toContain("streetAddress");
    expect(s).not.toContain("postalCode");
    expect(s).not.toContain("19.218331");
    expect(s).not.toContain("Ghodbunder");
    expect(s).not.toContain("400607");
    // locality and region stay
    expect(s).toContain('"addressLocality":"Thane"');
    expect(s).toContain('"addressRegion":"Maharashtra"');
  });

  it("includes geo and street for staff", () => {
    const [res] = projectJsonLd(facts, { team: true, ...loc }) as Obj[];
    expect(res.geo).toEqual({ "@type": "GeoCoordinates", latitude: 19.218331, longitude: 72.978088 });
    expect((res.address as Obj).streetAddress).toBe("Plot 7, Ghodbunder Road");
    expect((res.address as Obj).postalCode).toBe("400607");
  });

  it("includes location for the public only when the policy marks it public", () => {
    const [res] = projectJsonLd(facts, { team: false, locationPublic: true, ...loc }) as Obj[];
    expect(res.geo).toBeDefined();
  });

  it("uses absolute URLs and the visible breadcrumb trail", () => {
    const [, crumbs] = projectJsonLd(facts, { team: false, site: "https://example.test/" }) as Obj[];
    expect((crumbs.itemListElement as { item: string }[]).map((i) => i.item)).toEqual([
      "https://example.test/",
      "https://example.test/areas/thane",
      "https://example.test/areas/thane/thane-taluka",
      "https://example.test/projects/solitaire-b-p51700000197",
    ]);
  });

  it("serialises safely when a name tries to break out of the script", () => {
    const out = serializeJsonLd(projectJsonLd({ ...facts, name: "</script><script>x()</script>" }, { team: false, site: "https://e.test" }));
    expect(out).not.toContain("</");
    expect(() => JSON.parse(out)).not.toThrow();
  });

  it("sets an ISO dateModified on the WebPage", () => {
    const page = projectJsonLd(facts, { team: false, site: "https://e.test" }).at(-1) as Record<string, unknown>;
    expect(page.dateModified).toBe("2026-11-20T10:15:00Z");
  });
});

describe("publicFaq", () => {
  it("answers only from public fields and never mentions risk, dossier or location detail", () => {
    const faq = publicFaq(facts);
    expect(faq.length).toBeGreaterThanOrEqual(5);
    const text = JSON.stringify(faq).toLowerCase();
    for (const w of ["risk", "dossier", "recommendation", "ghodbunder", "400607", "19.21"]) expect(text).not.toContain(w);
    expect(text).toContain("p51700000197");
  });

  it("mentions the original date only when the completion moved", () => {
    const moved = publicFaq(facts).find((x) => x.q.includes("completed"))!;
    expect(moved.a).toContain("Dec 2026");
    expect(moved.a).toContain("Jun 2024");
    const same = publicFaq({ ...facts, originalCompletion: facts.currentCompletion }).find((x) => x.q.includes("completed"))!;
    expect(same.a).not.toContain("original");
  });

  it("omits questions with no data instead of inventing answers", () => {
    const bare = publicFaq({ ...facts, developer: null, taluka: null, district: null, status: null, projectType: null, currentCompletion: null, registrationDate: null });
    expect(bare.map((x) => x.q)).toEqual(["What is the MahaRERA registration number of Solitaire B?"]);
    expect(publicFaq({ ...facts, reraIds: [], developer: null, taluka: null, district: null, status: null, projectType: null, currentCompletion: null, registrationDate: null })).toEqual([]);
  });
});

describe("projectMetadata", () => {
  it("has canonical, og:url, an image and a twitter card", () => {
    const m = projectMetadata(facts, "https://example.test");
    expect(m.title).toBe("Solitaire B · Thane, Thane");
    expect(m.alternates?.canonical).toBe("/projects/solitaire-b-p51700000197");
    const og = m.openGraph as { url: string; images: { url: string }[] };
    expect(og.url).toBe("https://example.test/projects/solitaire-b-p51700000197");
    expect(og.images[0].url).toBe("https://example.test/brand/vantique-logo-full.png");
    const tw = m.twitter as Obj;
    expect(tw.card).toBe("summary_large_image");
    expect(String(m.description).length).toBeLessThanOrEqual(300);
  });

  it("uses a provided public image", () => {
    const og = projectMetadata({ ...facts, image: "/uploads/p/1.jpg" }, "https://example.test").openGraph as { images: { url: string }[] };
    expect(og.images[0].url).toBe("https://example.test/uploads/p/1.jpg");
  });
});
