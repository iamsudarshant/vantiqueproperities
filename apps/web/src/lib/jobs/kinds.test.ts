import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { JOB_KIND_KEYS, JOB_KINDS, isJobKind, redactSecrets, resolveJob, tail } from "./kinds";

const scripts = (JSON.parse(readFileSync(path.resolve(__dirname, "../../../package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;

describe("job kind allowlist", () => {
  it("covers exactly the collectors that have Run now buttons", () => {
    expect([...JOB_KIND_KEYS].sort()).toEqual(
      ["assets.logos", "assets.project_images", "enrich.sites", "geoverify.all", "legal.collect_match", "market.housiey", "monitor.health", "pipeline.run", "quality.score",
        "dd.discovery", "dd.image_analysis", "dd.document_analysis", "dd.consolidation", "dd.discrepancies", "dd.research", "dd.verification", "dd.apply",
        "dd.risk", "dd.report", "dd.all"].sort(),
    );
  });
  it("due-diligence stages: 10 stage kinds + dd.all, file selection validated", () => {
    expect(JOB_KIND_KEYS.filter((k) => k.startsWith("dd.") && k !== "dd.all")).toHaveLength(10);
    expect(resolveJob("dd.image_analysis").steps).toEqual([{ script: "dd:import", args: [] }, { script: "dd:ocr", args: ["--mode=missing"] }]);
    expect(resolveJob("dd.image_analysis", { mode: "failed" }).steps[1].args).toEqual(["--mode=failed"]);
    expect(resolveJob("dd.image_analysis", { files: [3, 1, 3] }).steps[1].args).toEqual(["--files=3.1"]);
    expect(resolveJob("dd.document_analysis", { files: "4,5" }).steps[0].args).toEqual(["--docs", "--files=4.5"]);
    for (const bad of [{ mode: "all; rm" }, { files: "1; rm -rf /" }, { files: [] }, { files: [-1] }, { files: Array.from({ length: 501 }, (_, i) => i + 1) }]) {
      expect(() => resolveJob("dd.image_analysis", bad)).toThrow();
    }
    expect(resolveJob("dd.apply").steps[0].args).toEqual(["--apply", "--quiet"]);
    expect(resolveJob("dd.verification").steps[0].args).toEqual(["--verify"]);
  });
  it("every step is an existing npm script with fixed arguments", () => {
    for (const k of JOB_KIND_KEYS) {
      const { steps } = resolveJob(k, k === "pipeline.run" ? { phase: 1 } : undefined);
      expect(steps.length).toBeGreaterThan(0);
      for (const s of steps) expect(scripts[s.script], `${k} -> ${s.script}`).toBeTruthy();
    }
    expect(resolveJob("legal.collect_match").steps.map((s) => s.script)).toEqual(["legal:collect", "legal:match"]);
    expect(resolveJob("market.housiey").steps).toEqual([{ script: "market:collect", args: ["--source", "housiey"] }, { script: "market:refresh", args: [] }]);
    expect(resolveJob("geoverify.all").steps.map((s) => s.script)).toEqual(["geoverify:sites", "geoverify:run", "locations:auto-approve"]);
  });
  it("refuses unknown kinds, prototype keys and command-like input", () => {
    for (const k of ["rm -rf /", "enrich:sites", "__proto__", "constructor", "toString", "", null, 42, { kind: "enrich.sites" }]) {
      expect(isJobKind(k)).toBe(false);
      expect(() => resolveJob(k)).toThrow("Unknown job.");
    }
  });
  it("pipeline phase must be a known phase number; nothing else reaches the arguments", () => {
    expect(resolveJob("pipeline.run", { phase: 3 }).steps[0].args).toEqual(["--phase", "3", "--no-wait"]);
    expect(resolveJob("pipeline.run", { phase: "3" }).params).toEqual({ phase: 3 });
    for (const bad of [{ phase: 99 }, { phase: "1; rm -rf /" }, { phase: -1 }, {}, null, { phase: 1.5 }]) expect(() => resolveJob("pipeline.run", bad)).toThrow();
    // Extra params on fixed kinds are ignored, never forwarded.
    expect(resolveJob("enrich.sites", { args: "--site 3; rm" })).toMatchObject({ params: {}, steps: [{ script: "enrich:sites", args: [] }] });
  });
  it("every kind has a label, an admin page and the admin role", () => {
    for (const k of JOB_KIND_KEYS) {
      const d = JOB_KINDS[k];
      expect(d.label.length).toBeGreaterThan(3);
      expect(d.page).toMatch(/^\/admin\//);
      expect(d.role).toBe("admin");
    }
  });
});

describe("log redaction", () => {
  it("removes credentials, keys and secret env values", () => {
    const env = { DATABASE_URL: "mysql://root:hunter22@localhost/vpapp_mmr", AUTH_SECRET: "s3cr3t-value-123", PATH: "/usr/bin" };
    const log = [
      "connecting to mysql://root:hunter22@localhost/vpapp_mmr",
      "auth s3cr3t-value-123 loaded",
      "ANTHROPIC_API_KEY=sk-ant-api03-abcdefghijklmnop",
      "Authorization: Bearer abcdefghijklmnopqrstuvwxyz",
      "smtp password: pa55word!",
      "aws AKIAABCDEFGHIJKLMNOP",
      "fetched https://user:pw@example.com/x",
      "PATH is /usr/bin",
    ].join("\n");
    const out = redactSecrets(log, env);
    for (const secret of ["hunter22", "s3cr3t-value-123", "sk-ant-api03", "abcdefghijklmnopqrstuvwxyz", "pa55word", "AKIAABCDEFGHIJKLMNOP", "user:pw@"]) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain("PATH is /usr/bin");
  });
  it("tail keeps the end of long logs", () => {
    const t = tail("a\n".repeat(10_000) + "END", 100);
    expect(t.length).toBeLessThanOrEqual(110);
    expect(t.endsWith("END")).toBe(true);
    expect(tail("short")).toBe("short");
  });
});
