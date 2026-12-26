import { describe, expect, it } from "vitest";
import { imageSize, PUBLIC_RIGHTS, sniffType, youtubeId } from "./media";

// Minimal valid 1x1 PNG
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64"));

describe("sniffType", () => {
  it("detects by magic bytes, not extension", () => {
    expect(sniffType(PNG)?.mime).toBe("image/png");
    expect(sniffType(Uint8Array.from(Buffer.from("%PDF-1.7\n")))?.kind).toBe("pdf");
    expect(sniffType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))?.mime).toBe("image/jpeg");
  });
  it("rejects anything else (e.g. HTML/SVG/scripts)", () => {
    expect(sniffType(Uint8Array.from(Buffer.from("<svg onload=alert(1)>")))).toBeNull();
    expect(sniffType(Uint8Array.from(Buffer.from("<html>")))).toBeNull();
  });
});

describe("imageSize", () => {
  it("reads PNG dimensions", () => {
    expect(imageSize(PNG)).toEqual({ width: 1, height: 1 });
  });
});

describe("youtubeId", () => {
  it("accepts YouTube URLs only", () => {
    expect(youtubeId("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(youtubeId("https://youtu.be/dQw4w9WgXcQ?t=3")).toBe("dQw4w9WgXcQ");
    expect(youtubeId("https://www.youtube.com/shorts/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(youtubeId("https://vimeo.com/123")).toBeNull();
    expect(youtubeId("javascript:alert(1)")).toBeNull();
    expect(youtubeId("https://evil.com/watch?v=dQw4w9WgXcQ")).toBeNull();
  });
});

describe("rights", () => {
  it("never treats unknown/link-only media as public", () => {
    expect(PUBLIC_RIGHTS.has("unknown")).toBe(false);
    expect(PUBLIC_RIGHTS.has("link_only")).toBe(false);
  });
});
