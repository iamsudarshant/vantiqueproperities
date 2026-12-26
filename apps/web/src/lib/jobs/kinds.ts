/**
 * Allowlist of admin jobs: kind -> fixed npm scripts + fixed arguments. The client only ever sends a kind (and, for
 * the pipeline, a phase number checked against PHASE_NUMBERS); the command line is built here and nowhere else.
 * The collectors keep their own robots.txt / politeness rules; nothing here changes them.
 *
 * Pure module (unit-tested).
 */
import { PHASE_NUMBERS } from "../pipeline/phases";

export type JobStep = { script: string; args: readonly string[] };
export type JobKindDef = {
  label: string;
  /** Where the "Run now" button lives. */
  page: string;
  /** Minimum role to start it (viewing status follows the page's own guard). */
  role: "editor" | "admin";
  /** After this long a lock is considered stale and can be taken over. */
  maxMinutes: number;
  /** Steps run in order; a failing step stops the job. */
  steps: (params: JobParams) => JobStep[];
  /** Validates the (optional) parameters; throws on anything else. */
  params?: (raw: unknown) => JobParams;
};
export type JobParams = Record<string, string | number>;

const fixed = (...steps: JobStep[]) => () => steps;

export const JOB_KINDS = {
  "enrich.sites": {
    label: "Crawl all approved developer sites", page: "/admin/enrichment", role: "admin", maxMinutes: 360,
    steps: fixed({ script: "enrich:sites", args: [] }),
  },
  "assets.logos": {
    label: "Fetch developer logos", page: "/admin/assets", role: "admin", maxMinutes: 240,
    steps: fixed({ script: "assets:logos", args: [] }),
  },
  "assets.project_images": {
    label: "Fetch project images", page: "/admin/assets", role: "admin", maxMinutes: 360,
    steps: fixed({ script: "assets:project-images", args: [] }),
  },
  "legal.collect_match": {
    label: "Collect IBBI lists and match promoters", page: "/admin/legal", role: "admin", maxMinutes: 360,
    steps: fixed({ script: "legal:collect", args: [] }, { script: "legal:match", args: [] }),
  },
  "market.housiey": {
    label: "Collect Housiey and refresh public prices", page: "/admin/market", role: "admin", maxMinutes: 360,
    steps: fixed({ script: "market:collect", args: ["--source", "housiey"] }, { script: "market:refresh", args: [] }),
  },
  "geoverify.all": {
    label: "Geo-verify: developer sites, scoring, auto-approve", page: "/admin/locations", role: "admin", maxMinutes: 360,
    steps: fixed(
      { script: "geoverify:sites", args: [] },
      { script: "geoverify:run", args: [] },
      { script: "locations:auto-approve", args: [] },
    ),
  },
  "pipeline.run": {
    label: "Run pipeline phase", page: "/admin/pipeline", role: "admin", maxMinutes: 720,
    params: (raw) => {
      const phase = Number((raw as { phase?: unknown } | null)?.phase);
      if (!PHASE_NUMBERS.includes(phase)) throw new Error("Unknown phase.");
      return { phase };
    },
    steps: (p) => [{ script: "pipeline:run", args: ["--phase", String(p.phase), "--no-wait"] }],
  },
  "quality.score": {
    label: "Recompute quality scores", page: "/admin/data-quality", role: "admin", maxMinutes: 120,
    steps: fixed({ script: "quality:score", args: [] }),
  },
  "monitor.health": {
    label: "Run health checks", page: "/admin/health", role: "admin", maxMinutes: 30,
    steps: fixed({ script: "monitor:health", args: ["--trigger=admin_job"] }),
  },
  // Due-diligence pipeline (docs/DUE_DILIGENCE_SPEC.md §3): one kind per stage, plus the whole run.
  "dd.discovery": {
    label: "Source files 1/10: discovery (scan /projects)", page: "/admin/source-files", role: "admin", maxMinutes: 30,
    steps: fixed({ script: "dd:scan", args: [] }),
  },
  "dd.image_analysis": {
    label: "Source files 2/10: image analysis (import transcriptions, OCR rescans)", page: "/admin/source-files", role: "admin", maxMinutes: 240,
    params: (raw) => ddOcrParams(raw),
    steps: (p) => [
      { script: "dd:import", args: [] },
      { script: "dd:ocr", args: p.files ? [`--files=${p.files}`] : [`--mode=${p.mode ?? "missing"}`] },
    ],
  },
  "dd.document_analysis": {
    label: "Source files 3/10: document analysis (PDF / Office)", page: "/admin/source-files", role: "admin", maxMinutes: 120,
    params: (raw) => ddOcrParams(raw),
    steps: (p) => [{ script: "dd:ocr", args: ["--docs", ...(p.files ? [`--files=${p.files}`] : [`--mode=${p.mode ?? "missing"}`])] }],
  },
  "dd.consolidation": {
    label: "Source files 4/10: consolidation by registration number", page: "/admin/source-files", role: "admin", maxMinutes: 30,
    steps: fixed({ script: "dd:consolidate", args: [] }),
  },
  "dd.discrepancies": {
    label: "Source files 5/10: discrepancies (conflict log)", page: "/admin/source-files", role: "admin", maxMinutes: 30,
    steps: fixed({ script: "dd:consolidate", args: ["--write"] }),
  },
  "dd.research": {
    label: "Source files 6/10: external research (IBBI matcher)", page: "/admin/source-files", role: "admin", maxMinutes: 120,
    steps: fixed({ script: "legal:match", args: [] }),
  },
  "dd.verification": {
    label: "Source files 7/10: verification (dry-run of the merge)", page: "/admin/source-files", role: "admin", maxMinutes: 60,
    steps: fixed({ script: "dd:merge", args: ["--verify"] }),
  },
  "dd.apply": {
    label: "Source files 8/10: apply to projects", page: "/admin/source-files", role: "admin", maxMinutes: 60,
    steps: fixed({ script: "dd:merge", args: ["--apply", "--quiet"] }),
  },
  "dd.risk": {
    label: "Source files 9/10: risk assessment", page: "/admin/source-files", role: "admin", maxMinutes: 60,
    steps: fixed({ script: "dd:risk", args: [] }),
  },
  "dd.report": {
    label: "Source files 10/10: report", page: "/admin/source-files", role: "admin", maxMinutes: 60,
    steps: fixed({ script: "dd:risk", args: ["--report"] }),
  },
  "dd.all": {
    label: "Source files: run the whole due-diligence pipeline", page: "/admin/source-files", role: "admin", maxMinutes: 360,
    steps: fixed({ script: "dd:all", args: ["--apply"] }),
  },
} satisfies Record<string, JobKindDef>;

/** dd image/document analysis: mode missing | failed, or an explicit file list (≤ 500 ids). */
function ddOcrParams(raw: unknown): JobParams {
  const r = (raw ?? {}) as { mode?: unknown; files?: unknown };
  if (r.files !== undefined && r.files !== null) {
    const list = Array.isArray(r.files) ? r.files : String(r.files).split(/[.,]/);
    const ids = list.map((x) => Number(x));
    if (!ids.length || ids.length > 500 || ids.some((n) => !Number.isInteger(n) || n <= 0)) throw new Error("Invalid file selection.");
    return { files: [...new Set(ids)].join(".") };
  }
  const mode = r.mode === undefined ? "missing" : r.mode;
  if (mode !== "missing" && mode !== "failed") throw new Error("Invalid mode.");
  return { mode };
}

export type JobKind = keyof typeof JOB_KINDS;
export const JOB_KIND_KEYS = Object.keys(JOB_KINDS) as JobKind[];

export function isJobKind(k: unknown): k is JobKind {
  return typeof k === "string" && Object.prototype.hasOwnProperty.call(JOB_KINDS, k);
}

export function jobDef(kind: JobKind): JobKindDef {
  return JOB_KINDS[kind] as JobKindDef;
}

/** Resolve a kind + raw params into validated params and the exact steps. Throws for anything not allowlisted. */
export function resolveJob(kind: unknown, rawParams?: unknown): { kind: JobKind; params: JobParams; steps: JobStep[] } {
  if (!isJobKind(kind)) throw new Error("Unknown job.");
  const def = jobDef(kind);
  const params = def.params ? def.params(rawParams) : {};
  const steps = def.steps(params);
  for (const s of steps) {
    if (!/^[a-z]+:[a-z-]+$/.test(s.script)) throw new Error("Invalid job step.");
    for (const a of s.args) if (!/^[A-Za-z0-9_=:.-]+$/.test(a)) throw new Error("Invalid job argument.");
  }
  return { kind, params, steps };
}

const SECRET_NAME = /(KEY|SECRET|TOKEN|PASSWORD|PASS|PWD|AUTH|SMTP|DATABASE_URL|CREDENTIAL)/i;

/**
 * Redact secrets before a log tail is stored: credentials in URLs, bearer tokens, Anthropic/AWS-style keys,
 * `name=value` pairs whose name looks secret, and the literal values of secret-looking env vars.
 */
export function redactSecrets(text: string, env: Record<string, string | undefined> = {}): string {
  let out = text;
  const literals = Object.entries(env)
    .filter(([k, v]) => SECRET_NAME.test(k) && v && v.length >= 6)
    .map(([, v]) => v as string)
    .sort((a, b) => b.length - a.length);
  for (const v of literals) out = out.split(v).join("[redacted]");
  return out
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^\s:/@]+):([^\s@/]+)@/gi, "$1$2:[redacted]@")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g, "Bearer [redacted]")
    .replace(/\bsk-[A-Za-z0-9_-]{10,}/g, "[redacted]")
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, "[redacted]")
    .replace(/\b([A-Za-z_]*(?:key|secret|token|password|passwd|pwd)[A-Za-z_]*)\s*[=:]\s*("[^"]*"|'[^']*'|[^\s,;]+)/gi, "$1=[redacted]");
}

/** Keep the last `max` characters (on a line boundary when possible). */
export function tail(text: string, max = 16_000): string {
  if (text.length <= max) return text;
  const cut = text.slice(-max);
  const nl = cut.indexOf("\n");
  return `[…]\n${nl >= 0 && nl < 500 ? cut.slice(nl + 1) : cut}`;
}
