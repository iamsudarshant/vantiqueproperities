/**
 * Detached runner for one admin_jobs row (started by the "Run now" buttons; see src/lib/jobs/store.ts).
 *
 *   node node_modules/tsx/dist/cli.mjs --env-file=.env.local scripts/run-admin-job.ts <jobId>
 *
 * Reads the job's kind + params from the DB, resolves them against the allowlist (src/lib/jobs/kinds.ts) and runs the
 * fixed npm scripts in order. stdout/stderr are kept as a redacted tail in admin_jobs.log_tail (flushed every few
 * seconds). The per-kind lock row is released at the end, whatever happens.
 */
import { spawn } from "node:child_process";
import { createConnection } from "../src/lib/pg-compat";
import { redactSecrets, resolveJob, tail } from "../src/lib/jobs/kinds";

const FLUSH_MS = 4000;

async function main() {
  const jobId = Number(process.argv[2]);
  if (!Number.isInteger(jobId) || jobId <= 0) throw new Error("usage: run-admin-job.ts <jobId>");
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  // pg-compat sessions run in UTC; jobs can run for hours, so no statement timeout on this connection.
  const db = await createConnection(url, { statementTimeoutMs: 0 });

  let log = "";
  const write = (s: string) => {
    log = tail(log + s, 64_000);
  };
  const flush = async () => {
    await db.query("UPDATE admin_jobs SET log_tail = ? WHERE id = ?", [tail(redactSecrets(log, process.env), 16_000), jobId]).catch(() => {});
  };

  let exitCode = 0;
  let status: "done" | "failed" = "done";
  try {
    const [[job]] = (await db.query("SELECT id, kind, args_json, status FROM admin_jobs WHERE id = ?", [jobId])) as unknown as [Array<{ kind: string; args_json: string | null; status: string }>];
    if (!job) throw new Error(`Job ${jobId} not found`);
    if (job.status !== "queued") throw new Error(`Job ${jobId} is ${job.status}, not queued`);
    const { steps } = resolveJob(job.kind, job.args_json ? JSON.parse(job.args_json) : undefined);
    await db.query("UPDATE admin_jobs SET status = 'running', started_at = UTC_TIMESTAMP(), pid = ? WHERE id = ? AND status = 'queued'", [process.pid, jobId]);

    const timer = setInterval(() => void flush(), FLUSH_MS);
    try {
      for (const step of steps) {
        write(`\n$ npm run ${step.script}${step.args.length ? ` -- ${step.args.join(" ")}` : ""}\n`);
        await flush();
        // Fixed, allowlisted tokens only (validated by resolveJob); a shell is needed on Windows for npm.cmd.
        const child = spawn(process.platform === "win32" ? "npm.cmd" : "npm", ["run", step.script, ...(step.args.length ? ["--", ...step.args] : [])], {
          cwd: process.cwd(), shell: process.platform === "win32", windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NODE_OPTIONS: "" },
        });
        child.stdout.on("data", (b: Buffer) => write(b.toString("utf8")));
        child.stderr.on("data", (b: Buffer) => write(b.toString("utf8")));
        const code: number = await new Promise((res) => {
          child.on("error", (e) => { write(`\n[runner] ${e.message}\n`); res(127); });
          child.on("close", (c) => res(c ?? 1));
        });
        write(`\n[runner] ${step.script} exited with ${code}\n`);
        // monitor:health reports check results via its exit code (1 = warnings, 2 = a failing check, 3 = crashed); only a crash fails the job.
        const okCodes = step.script === "monitor:health" ? [0, 1, 2] : [0];
        if (!okCodes.includes(code)) {
          exitCode = code;
          status = "failed";
          break;
        }
      }
    } finally {
      clearInterval(timer);
    }
  } catch (e) {
    status = "failed";
    exitCode = exitCode || 1;
    write(`\n[runner] ${e instanceof Error ? e.message : String(e)}\n`);
  } finally {
    await db.query("UPDATE admin_jobs SET status = ?, exit_code = ?, finished_at = UTC_TIMESTAMP(), log_tail = ? WHERE id = ?", [
      status, exitCode, tail(redactSecrets(log, process.env), 16_000), jobId,
    ]).catch(() => {});
    await db.query("DELETE FROM admin_job_locks WHERE job_id = ?", [jobId]).catch(() => {});
    await db.end().catch(() => {});
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
