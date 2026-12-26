import { afterEach, describe, expect, it } from "vitest";
import { clearAgents, gate, getAgent, listAgents, registerAgent, type PipelineAgent } from "./agent";
import { emptyHandOff } from "./contract";

const fake = (over: Partial<PipelineAgent> = {}): PipelineAgent => ({
  code: "A",
  phase: [0, 1],
  source: "askrera_csv",
  entityType: "rera",
  name: "fake",
  run: async (t) => emptyHandOff(t.taskId, "not_found", { notes: "checked" }),
  ...over,
});

afterEach(() => clearAgents());

describe("agent registry", () => {
  it("registers per phase and source", () => {
    const a = fake();
    registerAgent(a);
    expect(getAgent(0, "askrera_csv")).toBe(a);
    expect(getAgent(1, "askrera_csv")).toBe(a);
    expect(getAgent(2, "askrera_csv")).toBeNull();
    expect(listAgents()).toHaveLength(2);
  });

  it("refuses a second, different adapter for the same slot unless replace is set", () => {
    registerAgent(fake());
    expect(() => registerAgent(fake({ name: "other" }))).toThrow(/already registered/);
    registerAgent(fake({ name: "other" }), { replace: true });
    expect(getAgent(0, "askrera_csv")?.name).toBe("other");
  });

  it("validates source and agent codes", () => {
    expect(() => registerAgent(fake({ source: "Bad Source" }))).toThrow();
    expect(() => registerAgent(fake({ code: "Z" as never }))).toThrow();
    expect(() => registerAgent(fake({ phase: 9 }))).toThrow();
  });
});

describe("source_registry access gate", () => {
  const agent = fake();
  it("runs automated sources only when an adapter exists", () => {
    expect(gate("automated", { source: "osm", agent }).run).toBe(true);
    const held = gate("automated", { source: "osm", agent: null });
    expect(held).toMatchObject({ run: false, status: "queued", errorCode: "no_agent_registered" });
  });

  it("sends manual-only to the manual queue", () => {
    expect(gate("manual_only", { source: "maharera_portal", agent })).toMatchObject({ run: false, status: "manual_queue" });
  });

  it("runs licensed sources only with the credential env var", () => {
    expect(gate("licensed_only", { source: "mca", agent, env: {} })).toMatchObject({ run: false, status: "manual_queue", errorCode: "licensed_no_credential" });
    expect(gate("licensed_only", { source: "mca", agent, env: { PIPELINE_CREDENTIAL_MCA: " " } })).toMatchObject({ run: false, status: "manual_queue" });
    expect(gate("licensed_only", { source: "mca", agent, env: { PIPELINE_CREDENTIAL_MCA: "key" } }).run).toBe(true);
    const custom = fake({ credentialEnv: "MCA_API_KEY" });
    expect(gate("licensed_only", { source: "mca", agent: custom, env: { MCA_API_KEY: "k" } }).run).toBe(true);
    expect(gate("licensed_only", { source: "mca", agent: null, env: { PIPELINE_CREDENTIAL_MCA: "k" } })).toMatchObject({ status: "queued" });
  });

  it("gives blocked and excluded sources their status without running", () => {
    expect(gate("blocked_captcha", { source: "ecourts", agent })).toMatchObject({ run: false, status: "blocked_captcha" });
    expect(gate("blocked_auth", { source: "x", agent })).toMatchObject({ run: false, status: "blocked_auth" });
    expect(gate("policy_excluded", { source: "listing_portals", agent })).toMatchObject({ run: false, status: "skipped_policy" });
    expect(gate(null, { source: "unknown", agent })).toMatchObject({ run: false, status: "skipped_policy", errorCode: "source_not_registered" });
  });
});
