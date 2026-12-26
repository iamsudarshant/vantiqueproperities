import { describe, expect, it } from "vitest";
import { hashMpin, lockMinutes, maskPhone, needsRehash, normalizePhone, verifyMpin, weakMpinReason } from "./mpin";

// All PINs here are made up for tests.
describe("hashMpin / verifyMpin", () => {
  it("round-trips and rejects a different PIN", async () => {
    const h = await hashMpin("271828");
    expect(h).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$[\w+/]+\$[\w+/]{43}$/);
    expect(h).not.toContain("271828");
    expect(await verifyMpin("271828", h)).toBe(true);
    expect(await verifyMpin("271829", h)).toBe(false);
    expect(await verifyMpin("", h)).toBe(false);
    expect(needsRehash(h)).toBe(false);
  });

  it("uses a random salt per hash", async () => {
    const [a, b] = await Promise.all([hashMpin("314159"), hashMpin("314159")]);
    expect(a).not.toBe(b);
    expect(await verifyMpin("314159", a)).toBe(true);
    expect(await verifyMpin("314159", b)).toBe(true);
  });

  it("returns false for missing or malformed hashes and refuses non-6-digit input", async () => {
    expect(await verifyMpin("314159", null)).toBe(false);
    expect(await verifyMpin("314159", "plain")).toBe(false);
    expect(await verifyMpin("314159", "scrypt$x$8$1$abc$def")).toBe(false);
    await expect(hashMpin("12345")).rejects.toThrow();
    await expect(hashMpin("abcdef")).rejects.toThrow();
  });

  it("verifies hashes made with other stored parameters (and flags them for rehash)", async () => {
    const { scryptSync, randomBytes } = await import("node:crypto");
    const salt = randomBytes(16);
    const key = scryptSync("580412", salt, 32, { N: 16384, r: 8, p: 1 });
    const stored = `scrypt$16384$8$1$${salt.toString("base64url")}$${key.toString("base64url")}`;
    expect(await verifyMpin("580412", stored)).toBe(true);
    expect(needsRehash(stored)).toBe(true);
  });

  it("verifies legacy scrypt hashes at today's scrypt cost and flags them for an Argon2id rehash", async () => {
    const { scryptSync, randomBytes } = await import("node:crypto");
    const salt = randomBytes(16);
    const key = scryptSync("580413", salt, 32, { N: 32768, r: 8, p: 1, maxmem: 128 * 32768 * 8 * 2 });
    const stored = `scrypt$32768$8$1$${salt.toString("base64url")}$${key.toString("base64url")}`;
    expect(await verifyMpin("580413", stored)).toBe(true);
    expect(await verifyMpin("580414", stored)).toBe(false);
    expect(needsRehash(stored)).toBe(true);
  });

  it("flags Argon2id hashes with weaker parameters and rejects a tampered hash", async () => {
    const { hash } = await import("@node-rs/argon2");
    const weak = await hash("580415", { algorithm: 2, memoryCost: 4096, timeCost: 1, parallelism: 1 });
    expect(await verifyMpin("580415", weak)).toBe(true);
    expect(needsRehash(weak)).toBe(true);
    const good = await hashMpin("580415");
    expect(await verifyMpin("580415", good.slice(0, -4) + "AAAA")).toBe(false);
    expect(await verifyMpin("580415", "$argon2id$garbage")).toBe(false);
  });
});

describe("weakMpinReason", () => {
  it.each(["000000", "777777", "123456", "654321", "234567", "987654", "567890", "098765", "012345", "121212", "123123", "909090"])(
    "rejects %s",
    (pin) => expect(weakMpinReason(pin)).not.toBeNull(),
  );
  it.each(["580412", "271828", "314159", "902741", "135792"])("accepts %s", (pin) => expect(weakMpinReason(pin)).toBeNull());
  it("rejects the current PIN and malformed input", () => {
    expect(weakMpinReason("580412", "580412")).toMatch(/different/);
    expect(weakMpinReason("58041")).toMatch(/6 digits/);
    expect(weakMpinReason("58041a")).toMatch(/6 digits/);
  });
});

describe("normalizePhone", () => {
  it.each([
    ["9876543210", "+919876543210"],
    ["98765 43210", "+919876543210"],
    ["098765-43210", "+919876543210"],
    ["919876543210", "+919876543210"],
    ["+91 98765 43210", "+919876543210"],
    ["(+91) 98765-43210", "+919876543210"],
    ["+14155550123", "+14155550123"],
  ])("%s -> %s", (raw, out) => expect(normalizePhone(raw)).toBe(out));
  it.each(["", "12345", "5876543210", "+91 5876543210", "98765432101", "+0123456789", "abc9876543210", "+91987654321"])("rejects %j", (raw) =>
    expect(normalizePhone(raw)).toBeNull(),
  );
  it("masks for display", () => {
    expect(maskPhone("+919876543210")).toBe("+91******3210");
    expect(maskPhone(null)).toBe("");
  });
});

describe("lockMinutes", () => {
  it("starts at 15 minutes, doubles on repeats and caps at 24 h", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7, 50].map(lockMinutes)).toEqual([15, 30, 60, 120, 240, 480, 960, 1440, 1440]);
    expect(lockMinutes(-3)).toBe(15);
  });
});
