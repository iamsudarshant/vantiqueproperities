import { describe, expect, it } from "vitest";
import { fingerprint, normaliseMessage, topFrame } from "./track";

describe("error grouping", () => {
  it("groups messages that differ only in ids, numbers and quoted values", () => {
    expect(normaliseMessage('Project 123 not found for "abc"')).toBe(normaliseMessage("Project 99 not found for 'xyz'"));
    const a = fingerprint({ source: "server", message: "Timeout after 3000 ms", stack: "Error\n    at run (/app/src/lib/a.ts:10:5)" });
    const b = fingerprint({ source: "server", message: "Timeout after 5000 ms", stack: "Error\n    at run (/app/src/lib/a.ts:12:9)" });
    expect(a).toBe(b);
    expect(fingerprint({ source: "client", message: "Timeout after 3000 ms", stack: null })).not.toBe(a);
  });

  it("takes the first frame from our own code", () => {
    const stack = "Error: x\n    at f (node:internal/x:1:1)\n    at g (/app/node_modules/pg/a.js:2:2)\n    at h (/app/src/lib/b.ts:3:3)";
    expect(topFrame(stack)).toBe("at h (/app/src/lib/b.ts");
    expect(topFrame(null)).toBe("");
  });
});
