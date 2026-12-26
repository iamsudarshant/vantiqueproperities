import { describe, expect, it } from "vitest";
import { choosePrimary, classifyImage, extractImageCandidates, skipAfterDownload, skipBeforeDownload, type ImageCandidate } from "./images";

const PAGE = "https://www.example-builder.test/projects/sky-heights";

// Synthetic fixture (no real site content).
const HTML = `<html><head>
<script type="application/ld+json">{"@type":"ApartmentComplex","name":"Sky Heights","image":["https://cdn.example-builder.test/sky/aerial-view.jpg",{"@type":"ImageObject","contentUrl":"/sky/masterplan.jpg","caption":"Master plan","width":"1600","height":"1200"}]}</script>
<script type="application/ld+json">{"@type":"Organization","logo":"/logo.png","image":"/brand.png"}</script>
</head><body>
<img src="/sky/elevation-tower-a.jpg" alt="Sky Heights Tower A" width="1200" height="800">
<img src="data:image/gif;base64,R0lGOD" data-src="/sky/clubhouse.jpg" alt="Clubhouse">
<img srcset="/sky/2bhk-floor-plan-480.jpg 480w, /sky/2bhk-floor-plan-1200.jpg 1200w" src="/sky/2bhk-floor-plan-480.jpg" alt="2 BHK">
<img src="/sky/location-map.png" alt="">
<img src="/sky/construction-update-jan.jpg" alt="Construction status January">
<img src="/sky/happy-family-living-room.jpg" alt="Happy family">
<img src="/uploads/shutterstock_123456.jpg" alt="City skyline">
<img src="/img/icons/whatsapp.png" alt="Chat">
<img src="/sky/thumb.jpg" width="120" height="80" alt="Pool">
<img src="/sky/divider.svg" alt="">
<img src="/sky/elevation-tower-a.jpg" alt="duplicate">
<picture><source type="image/webp" srcset="/sky/podium-garden.webp 1600w"><img src="/sky/podium-garden.jpg" alt="Podium garden"></picture>
<img src="/sky/IMG_2041.jpg" alt="">
</body></html>`;

describe("extractImageCandidates", () => {
  const c = extractImageCandidates(HTML, PAGE);
  const by = (suffix: string) => c.find((x) => x.url.endsWith(suffix));

  it("collects img, lazy, srcset (widest), picture sources and JSON-LD images, de-duplicated", () => {
    expect(by("/sky/elevation-tower-a.jpg")).toMatchObject({ alt: "Sky Heights Tower A", declaredWidth: 1200, declaredHeight: 800 });
    expect(by("/sky/clubhouse.jpg")).toBeTruthy();
    expect(by("/sky/2bhk-floor-plan-1200.jpg")?.declaredWidth).toBe(1200);
    expect(by("/sky/podium-garden.webp")?.from).toBe("source");
    expect(by("/sky/aerial-view.jpg")?.from).toBe("jsonld");
    expect(by("/sky/masterplan.jpg")).toMatchObject({ alt: "Master plan", declaredWidth: 1600 });
    expect(c.filter((x) => x.url.endsWith("/sky/elevation-tower-a.jpg"))).toHaveLength(1);
    expect(c.some((x) => x.url.startsWith("data:"))).toBe(false);
  });

  it("ignores Organization images and logos in JSON-LD", () => {
    expect(c.some((x) => x.url.endsWith("/brand.png") || x.url.endsWith("/logo.png"))).toBe(false);
  });

  it("classifies by URL, alt and file name", () => {
    expect(classifyImage(by("/sky/elevation-tower-a.jpg")!)).toBe("elevation");
    expect(classifyImage(by("/sky/clubhouse.jpg")!)).toBe("amenity");
    expect(classifyImage(by("/sky/2bhk-floor-plan-1200.jpg")!)).toBe("floor_plan");
    expect(classifyImage(by("/sky/location-map.png")!)).toBe("location_map");
    expect(classifyImage(by("/sky/construction-update-jan.jpg")!)).toBe("site_photo");
    expect(classifyImage(by("/sky/masterplan.jpg")!)).toBe("layout_plan");
    expect(classifyImage(by("/sky/aerial-view.jpg")!)).toBe("elevation");
    expect(classifyImage(by("/sky/podium-garden.webp")!)).toBe("amenity");
    expect(classifyImage(by("/sky/IMG_2041.jpg")!)).toBe("other");
  });

  it("plans win over photos when both words appear", () => {
    const cand = (url: string, alt = ""): ImageCandidate => ({ url, alt, title: "", cls: "", from: "img", declaredWidth: null, declaredHeight: null });
    expect(classifyImage(cand("https://x.test/tower-b/typical-floor-plan.jpg"))).toBe("floor_plan");
    expect(classifyImage(cand("https://x.test/amenities/site-layout.jpg"))).toBe("layout_plan");
    expect(classifyImage(cand("https://x.test/a.jpg", "Facade at night"))).toBe("elevation");
  });

  it("skips people, stock, icons, tiny and non-photo formats with a reason", () => {
    expect(skipBeforeDownload(by("/sky/happy-family-living-room.jpg")!)?.decision).toBe("skipped_people");
    expect(skipBeforeDownload(by("/uploads/shutterstock_123456.jpg")!)?.decision).toBe("skipped_stock");
    expect(skipBeforeDownload(by("/img/icons/whatsapp.png")!)?.decision).toBe("skipped_icon");
    expect(skipBeforeDownload(by("/sky/thumb.jpg")!)).toMatchObject({ decision: "skipped_small" });
    expect(skipBeforeDownload(by("/sky/divider.svg")!)?.decision).toBe("skipped_type");
    expect(skipBeforeDownload(by("/sky/elevation-tower-a.jpg")!)).toBeNull();
    expect(skipBeforeDownload(by("/sky/clubhouse.jpg")!)).toBeNull();
  });

  it("checks real dimensions after download", () => {
    expect(skipAfterDownload(299, 200)?.decision).toBe("skipped_small");
    expect(skipAfterDownload(300, 200)).toBeNull();
    expect(skipAfterDownload(300, 102)?.decision).toBe("skipped_small"); // app-store badge
    const raw = (p: string): ImageCandidate => ({ url: "https://x.test"+p, alt: "", title: "", cls: "", from: "img" as const, declaredWidth: null, declaredHeight: null });
    expect(skipBeforeDownload(raw("/images/footer/app-store.png"))?.decision).toBe("skipped_icon");
    expect(skipBeforeDownload(raw("/images/footer/google-pay.png"))?.decision).toBe("skipped_icon");
    expect(skipBeforeDownload(raw("/images/Union-bg.png"))?.decision).toBe("skipped_icon");
    expect(skipBeforeDownload(raw("/uploads/Shot_1_1_crop_w_a44052e633.jpg"))).toBeNull();
    expect(skipBeforeDownload(raw("/uploads/Top_Dawn_Cam_d6028b972d.jpg"))).toBeNull();
  });
});

describe("choosePrimary", () => {
  const a = (o: Partial<Parameters<typeof choosePrimary>[0][number]>) => ({
    id: 1, assetType: "elevation", rights: "official_builder", displayApproved: false, reviewStatus: "pending", width: 1000, height: 800, ...o,
  });
  it("one elevation: MahaRERA first, then approved, then largest; never rejected or non-elevation", () => {
    expect(choosePrimary([a({ id: 1 }), a({ id: 2, rights: "official_regulatory", width: 400, height: 300 })])?.id).toBe(2);
    expect(choosePrimary([a({ id: 1, width: 2000 }), a({ id: 2, displayApproved: true })])?.id).toBe(2);
    expect(choosePrimary([a({ id: 1 }), a({ id: 2, width: 3000, height: 2000 })])?.id).toBe(2);
    expect(choosePrimary([a({ id: 1, reviewStatus: "rejected" }), a({ id: 2, assetType: "amenity" })])).toBeNull();
  });
});
