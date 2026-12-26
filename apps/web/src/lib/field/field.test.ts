import { describe, expect, it } from "vitest";
import { configBedrooms, configLabel, parseLegacyLabel, validateConfig, type StructuredConfig } from "./config-types";
import { contactSchema, whatsappHref } from "./contacts-schema";
import { assetTypeFor, formatBytes, isDocRole, roleLabel, sniffUpload } from "./media-types";

const cfg = (p: Partial<StructuredConfig>): StructuredConfig => ({ configType: "standard", unitType: null, convertedFrom: null, jodiUnits: [], customLabel: null, ...p });

describe("configurations", () => {
  it("labels standard, converted and jodi units", () => {
    expect(configLabel(cfg({ unitType: "1RK" }))).toBe("1 RK");
    expect(configLabel(cfg({ unitType: "2.5BHK" }))).toBe("2.5 BHK");
    expect(configLabel(cfg({ configType: "converted", unitType: "2BHK", convertedFrom: "1.5BHK" }))).toBe("2 BHK (converted from 1.5 BHK)");
    expect(configLabel(cfg({ configType: "converted", unitType: "3BHK" }))).toBe("3 BHK (converted)");
    // Order-independent: 2BHK+1BHK is the same jodi as 1BHK+2BHK.
    expect(configLabel(cfg({ configType: "jodi", jodiUnits: ["2BHK", "1BHK"] }))).toBe("Jodi: 1 BHK + 2 BHK");
    expect(configLabel(cfg({ configType: "jodi", jodiUnits: ["2BHK", "2BHK"] }))).toBe("Jodi: 2 BHK + 2 BHK");
    expect(configLabel(cfg({ customLabel: " Duplex " }))).toBe("Duplex");
  });

  it("sorts by bedrooms; a jodi counts all its rooms", () => {
    expect(configBedrooms(cfg({ unitType: "1RK" }))).toBe(0.5);
    expect(configBedrooms(cfg({ configType: "jodi", jodiUnits: ["1BHK", "2BHK"] }))).toBe(3);
    expect(configBedrooms(cfg({ customLabel: "3 BHK deluxe" }))).toBe(3);
    expect(configBedrooms(cfg({ customLabel: "Price range" }))).toBeNull();
  });

  it("validates", () => {
    expect(validateConfig(cfg({ unitType: "2BHK" }))).toBeNull();
    expect(validateConfig(cfg({}))).toMatch(/unit type/);
    expect(validateConfig(cfg({ unitType: "9BHK" }))).toMatch(/Unknown/);
    expect(validateConfig(cfg({ configType: "jodi", jodiUnits: ["1BHK"] }))).toMatch(/at least two/);
    expect(validateConfig(cfg({ configType: "jodi", jodiUnits: ["1BHK", "SHOP"] }))).toMatch(/flat types/);
    expect(validateConfig(cfg({ configType: "jodi", jodiUnits: ["1BHK", "1BHK", "2BHK"] }))).toBeNull();
    expect(validateConfig(cfg({ configType: "converted", unitType: "2BHK", convertedFrom: "2BHK" }))).toMatch(/differ/);
    expect(validateConfig(cfg({ configType: "converted", unitType: "SHOP" }))).toMatch(/Only flats/);
    expect(validateConfig(cfg({ customLabel: "<script>" }))).toMatch(/unit type/);
  });

  it("reads older free-text rows", () => {
    expect(parseLegacyLabel("2 BHK")).toMatchObject({ unitType: "2BHK", customLabel: null });
    expect(parseLegacyLabel("1rk")).toMatchObject({ unitType: "1RK" });
    expect(parseLegacyLabel("Price range")).toMatchObject({ unitType: null, customLabel: "Price range" });
  });
});

describe("media types", () => {
  const bytes = (...parts: Array<string | number[]>) => new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));
  it("sniffs uploads from their bytes", () => {
    expect(sniffUpload(bytes([0xff, 0xd8, 0xff, 0xe0]))?.kind).toBe("image");
    expect(sniffUpload(bytes("%PDF-1.7"))?.kind).toBe("pdf");
    expect(sniffUpload(bytes([0, 0, 0, 0x18], "ftypmp42", [0, 0]))).toMatchObject({ kind: "video", ext: "mp4" });
    expect(sniffUpload(bytes([0, 0, 0, 0x14], "ftypqt  ", [0, 0]))).toMatchObject({ kind: "video", ext: "mov" });
    expect(sniffUpload(bytes([0, 0, 0, 0x18], "ftypheic", [0, 0]))).toMatchObject({ kind: "image", ext: "heic" });
    expect(sniffUpload(bytes([0x1a, 0x45, 0xdf, 0xa3, 0x01]))).toMatchObject({ kind: "video", ext: "webm" });
    expect(sniffUpload(bytes("<svg xmlns"))).toBeNull();
    expect(sniffUpload(bytes("<html>"))).toBeNull();
  });
  it("labels roles and keeps documents out of card images", () => {
    expect(roleLabel("unit_layout")).toBe("Flat layout / unit plan");
    expect(isDocRole("floor_plan")).toBe(true);
    expect(isDocRole("gallery")).toBe(false);
    expect(assetTypeFor("price_sheet")).toBe("brochure");
    expect(assetTypeFor("gallery")).toBe("site_photo");
    expect(formatBytes(84 * 1024 * 1024)).toBe("84 MB");
  });
});

describe("site contacts", () => {
  const base = { role: "sales_manager", name: "Asha Rao", designation: "", phone: "", altPhone: "", email: "", notes: "", isPrimary: false };
  it("normalises phone and email", () => {
    const r = contactSchema.safeParse({ ...base, phone: "098765 43210", email: "Asha@Example.com" });
    expect(r.success && r.data).toMatchObject({ phone: "+919876543210", email: "asha@example.com", designation: null });
  });
  it("needs a phone or email, and valid ones", () => {
    expect(contactSchema.safeParse(base).success).toBe(false);
    expect(contactSchema.safeParse({ ...base, phone: "12345" }).success).toBe(false);
    expect(contactSchema.safeParse({ ...base, email: "not-an-email" }).success).toBe(false);
    expect(contactSchema.safeParse({ ...base, role: "boss", phone: "9876543210" }).success).toBe(false);
  });
  it("builds WhatsApp links only for normalised numbers", () => {
    expect(whatsappHref("+919876543210")).toBe("https://wa.me/919876543210");
    expect(whatsappHref("98765")).toBeNull();
  });
});
