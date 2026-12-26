/**
 * Agent / adapter interface, the agent registry, and the source_registry access gate.
 *
 * An adapter is a `PipelineAgent` that handles ONE source for one or more phases. It registers itself with
 * `registerAgent(...)` at module load; the module is imported from `./adapters.ts` (or passed to the CLI
 * with `--adapter <path>`). See docs/PIPELINE.md → "How to write an adapter".
 *
 * Pure module (no database), safe to import from adapters and tests.
 */
import type { AgentCode, HandOff } from "./contract";
import type { PipelineFetcher } from "./limiter";

export type { AgentCode } from "./contract";
export type EntityType = "rera" | "promoter" | "group";
export type SourceAccess = "automated" | "manual_only" | "licensed_only" | "blocked_captcha" | "blocked_auth" | "policy_excluded";
export type JobStatus =
  | "queued" | "running" | "done" | "partial" | "not_found" | "failed" | "blocked_captcha" | "blocked_auth" | "skipped_policy" | "manual_queue";

export const TERMINAL_STATUSES: readonly JobStatus[] = [
  "done", "partial", "not_found", "failed", "blocked_captcha", "blocked_auth", "skipped_policy", "manual_queue",
];
export const MANUAL_STATUSES: readonly JobStatus[] = ["manual_queue", "blocked_captcha", "blocked_auth"];

/** What the orchestrator hands to `run`. */
export type AgentTask = {
  jobId: number;
  /** `phase{N}:{entityId}:{source}`; echo it back as `HandOff.task_id`. */
  taskId: string;
  phase: number;
  agent: AgentCode;
  entityType: EntityType;
  /** RERA ID (entityType 'rera'), developers.id (promoter) or developer_groups.id (group), as a string. */
  entityId: string;
  source: string;
  /** 1 on the first try; at most MAX_ATTEMPTS. */
  attempt: number;
};

export type SaveEvidenceInput = { body: Buffer | string; ext: string; mime?: string; fetchedAt?: Date };

/** Services the orchestrator provides to every run. */
export type AgentContext = {
  /** Shared polite fetcher: robots.txt, 2–3 s + jitter per domain, ≤ 4 concurrent per domain, 429/5xx backoff. */
  fetcher: PipelineFetcher;
  /** Stores raw HTML/JSON/PDF as raw/{source}/{entity}/{fetched_at}.{ext} + a raw_evidence row; returns the path. */
  saveEvidence(input: SaveEvidenceInput): Promise<string>;
  now(): Date;
  /** Aborted when the task times out; pass it to long operations. */
  signal: AbortSignal;
  log(message: string): void;
};

export interface PipelineAgent {
  /** Spec agent letter (A–H, Q). */
  code: AgentCode;
  /** Phase(s) this adapter serves. Phase 0 (pilot) runs every agent, so include 0 to take part in the pilot. */
  phase: number | readonly number[];
  /** source_registry.code. The registry's `access` decides whether `run` is ever called. */
  source: string;
  entityType: EntityType;
  /** Short human name for reports. */
  name?: string;
  /** Frozen parser version (Phase 0 step 5); recorded on every job result. */
  parserVersion?: string;
  /** For licensed_only sources: env var holding the credential. Default PIPELINE_CREDENTIAL_<SOURCE>. */
  credentialEnv?: string;
  /** Fields a complete record has, per table. Used for the parser fill rate (stop rule). */
  expectedFields?: Readonly<Record<string, readonly string[]>>;
  /** Per-task timeout, default 120 s. */
  timeoutMs?: number;
  run(task: AgentTask, ctx: AgentContext): Promise<HandOff>;
  /**
   * Optional: write the hand-off yourself (tables the generic persister does not handle, e.g. litigation,
   * media_assets). Runs inside the job's transaction; return the tables written. Must follow the same rules:
   * provenance on every value, MahaRERA wins, history before overwrite (use ./provenance `writeField`).
   */
  persist?: (handoff: HandOff, task: AgentTask, conn: import("@/lib/pg-compat").PoolConnection) => Promise<string[]>;
}

/* ---------------------------------------------------------------- registry */

declare global {
  var __vpappPipelineAgents: Map<string, PipelineAgent> | undefined;
}

function store(): Map<string, PipelineAgent> {
  globalThis.__vpappPipelineAgents ??= new Map();
  return globalThis.__vpappPipelineAgents;
}

const key = (phase: number, source: string) => `${phase}:${source}`;
const phasesOf = (a: PipelineAgent): number[] => (typeof a.phase === "number" ? [a.phase] : [...a.phase]);

/**
 * Register an adapter. One adapter per (phase, source). Registering the same object twice is a no-op
 * (module re-evaluation); a different adapter for a taken slot throws unless `replace` is set.
 */
export function registerAgent(agent: PipelineAgent, opts: { replace?: boolean } = {}): void {
  if (!/^[a-z0-9_]{1,64}$/.test(agent.source)) throw new Error(`Invalid source code "${agent.source}"`);
  if (!"ABCDEFGHQ".includes(agent.code) || agent.code.length !== 1) throw new Error(`Invalid agent code "${agent.code}"`);
  const phases = phasesOf(agent);
  if (!phases.length || phases.some((p) => !Number.isInteger(p) || p < 0 || p > 7)) throw new Error(`Invalid phase for ${agent.source}`);
  for (const p of phases) {
    const k = key(p, agent.source);
    const prev = store().get(k);
    if (prev && prev !== agent && !opts.replace && !(prev.code === agent.code && prev.name === agent.name && prev.parserVersion === agent.parserVersion)) {
      throw new Error(`An adapter for phase ${p} / source ${agent.source} is already registered (${prev.name ?? prev.code})`);
    }
    store().set(k, agent);
  }
}

export function getAgent(phase: number, source: string): PipelineAgent | null {
  return store().get(key(phase, source)) ?? null;
}

export function listAgents(): { phase: number; source: string; agent: PipelineAgent }[] {
  return [...store().entries()].map(([k, agent]) => {
    const [p, source] = k.split(":");
    return { phase: Number(p), source, agent };
  });
}

/** Tests only. */
export function clearAgents(): void {
  store().clear();
}

/* ---------------------------------------------------------------- access gate */

export function defaultCredentialEnv(source: string): string {
  return `PIPELINE_CREDENTIAL_${source.toUpperCase()}`;
}

export type GateDecision =
  | { run: true; reason: string }
  /** `queued` + no_agent_registered = held until an adapter exists (not terminal, not a failure). */
  | { run: false; status: Exclude<JobStatus, "running" | "done" | "partial" | "not_found" | "failed">; errorCode: string; reason: string };

/**
 * source_registry.access decides whether a source may run. A disallowed source is never run.
 *   automated        → run (held in the queue while no adapter is registered)
 *   manual_only      → manual_queue
 *   licensed_only    → run only if the credential env var is set (and an adapter exists), else manual_queue
 *   blocked_captcha / blocked_auth → that status (part of the manual-review queue)
 *   policy_excluded  → skipped_policy
 *   not in registry  → skipped_policy
 */
export function gate(
  access: SourceAccess | null | undefined,
  opts: { source: string; agent: PipelineAgent | null; env?: Record<string, string | undefined> },
): GateDecision {
  const env = opts.env ?? process.env;
  switch (access) {
    case "automated":
      return opts.agent
        ? { run: true, reason: "automated" }
        : { run: false, status: "queued", errorCode: "no_agent_registered", reason: "automated source, but no adapter is registered yet" };
    case "licensed_only": {
      const envName = opts.agent?.credentialEnv ?? defaultCredentialEnv(opts.source);
      const has = typeof env[envName] === "string" && env[envName]!.trim() !== "";
      if (!has) return { run: false, status: "manual_queue", errorCode: "licensed_no_credential", reason: `licensed source; ${envName} is not set` };
      return opts.agent
        ? { run: true, reason: `licensed (${envName} set)` }
        : { run: false, status: "queued", errorCode: "no_agent_registered", reason: "licensed credential present, but no adapter is registered yet" };
    }
    case "manual_only":
      return { run: false, status: "manual_queue", errorCode: "manual_only", reason: "source is manual-only (source_registry)" };
    case "blocked_captcha":
      return { run: false, status: "blocked_captcha", errorCode: "source_blocked_captcha", reason: "source is CAPTCHA-gated; manual or licensed handling" };
    case "blocked_auth":
      return { run: false, status: "blocked_auth", errorCode: "source_blocked_auth", reason: "source requires a login; manual or licensed handling" };
    case "policy_excluded":
      return { run: false, status: "skipped_policy", errorCode: "policy_excluded", reason: "source is excluded by policy (terms of use)" };
    default:
      return { run: false, status: "skipped_policy", errorCode: "source_not_registered", reason: "source is not in source_registry" };
  }
}
