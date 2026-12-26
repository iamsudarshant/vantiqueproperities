import { describe, expect, it } from "vitest";
import { optimizedSrc, optimizedSrcSet } from "./image-url";

describe("optimizedSrc", () => {
  it("sends local raster uploads through the image optimiser", () => {
    expect(optimizedSrc("/uploads/projects/a.jpg", 640)).toBe("/_next/image?url=%2Fuploads%2Fprojects%2Fa.jpg&w=640&q=75");
    expect(optimizedSrcSet("/uploads/a.webp", [640, 1080])).toContain("w=1080&q=75 1080w");
  });
  it("leaves SVGs, remote URLs and other paths alone", () => {
    for (const u of ["/uploads/logo.svg", "https://cdn.example.com/a.jpg", "/brand/x.png", "/uploads/a.jpg?x=1"]) {
      expect(optimizedSrc(u, 640)).toBe(u);
      expect(optimizedSrcSet(u, [640])).toBeUndefined();
    }
  });
});
