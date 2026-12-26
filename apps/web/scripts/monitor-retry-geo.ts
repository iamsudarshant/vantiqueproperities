/**
 * Resumes the Overpass geo jobs when a mirror is reachable: runs the existing npm scripts `geo:highways` and
 * `geo:osm-locate` (unchanged) with --max-minutes, one after the other. Both resume from their tile caches.
 *
 *   npm run monitor:retry-geo
 *   npm run monitor:retry-geo -- --max-minutes=25 --force --only=geo:highways
 *
 * - A lock file (data/monitor/retry-geo.lock) prevents concurrent runs; a lock whose process is gone, or that is
 *   older than 3 hours, is treated as stale and replaced.
 * - One probe request per mirror decides whether to run at all.
 * - A job that exits 0 (coverage complete) is marked complete in data/monitor/retry-geo-state.json and is not
 *   re-run on later passes (use --force to run it again). Exit 2 (fetch incomplete) is retried next time.
 * - Output of each job is appended to data/monitor/retry-geo.log.
 *
 * Exit code: 0 done/nothing to do, 1 a job errored, 4 locked (another run active), 5 no mirror reachable.
 */
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync, closeSync } from "node:fs";
import path from "node:path";
import { checkOverpass, monitorDir, readRetryGeoState, repoRoot, type RetryGeoState } from "../src/lib/monitor/checks";

const JOBS = ["geo:highways", "geo:osm-locate"] as const;
const STALE_LOCK_MS = 3 * 3_600_000;
const arg = (name: string) => process.argv.find((x) => x.startsWith(`--${name}=`))?.slice(name.length + 3);

const root = repoRoot(path.resolve(__dirname, ".."));
const dir = monitorDir(root);
const lockFile = path.join(dir, "retry-geo.lock");
const stateFile = path.join(dir, "retry-geo-state.json");
const logFile = path.join(dir, "retry-geo.log");
const webDir = path.resolve(__dirname, "..");

const log = (msg: string) => {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  appendFileSync(logFile, `${line}\n`);
};

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Atomically creates the lock (O_EXCL). Returns false if a live, fresh lock exists. */
function acquireLock(): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lockFile, "wx");
      writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
      closeSync(fd);
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      let pid = 0;
      try {
        pid = Number(JSON.parse(readFileSync(lockFile, "utf8")).pid) || 0;
      } catch {}
      const age = Date.now() - statSync(lockFile).mtimeMs;
      if (pid && alive(pid) && age < STALE_LOCK_MS) return false;
      log(`removing stale lock (pid ${pid || "?"}, ${Math.round(age / 60000)} min old)`);
      unlinkSync(lockFile);
    }
  }
  return false;
}

function releaseLock() {
  try {
    const pid = Number(JSON.parse(readFileSync(lockFile, "utf8")).pid);
    if (pid === process.pid) unlinkSync(lockFile);
  } catch {}
}

/** Runs `npm run <job> -- --max-minutes=N`; returns its exit code and the last JSON-ish summary lines. */
function runJob(job: string, maxMinutes: number): Promise<{ code: number | null; summary: string }> {
  return new Promise((resolve) => {
    // Fixed command and arguments (no user input), so shell:true (needed for npm.cmd on Windows) is safe.
    const child = spawn("npm", ["run", job, "--", `--max-minutes=${maxMinutes}`], { cwd: webDir, shell: true, env: process.env });
    let tail = "";
    const onData = (d: Buffer) => {
      appendFileSync(logFile, d);
      tail = (tail + d.toString()).slice(-4000);
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("error", (e) => {
      appendFileSync(logFile, `spawn error: ${e.message}\n`);
      resolve({ code: null, summary: e.message });
    });
    child.on("close", (code) => {
      const m = tail.match(/"coverage":\s*"([^"]+)"/) ?? tail.match(/"tiles\w*":\s*\d+/);
      resolve({ code, summary: m ? m[0] : tail.trim().split(/\r?\n/).slice(-1)[0]?.slice(0, 200) ?? "" });
    });
  });
}

async function main() {
  mkdirSync(dir, { recursive: true });
  const force = process.argv.includes("--force");
  const maxMinutes = Math.max(1, Number(arg("max-minutes") ?? 25) || 25);
  const only = arg("only");
  if (!acquireLock()) {
    log("another retry-geo run holds the lock; exiting");
    process.exitCode = 4;
    return;
  }
  const state: RetryGeoState = readRetryGeoState(root) ?? {};
  state.jobs ??= {};
  const save = () => writeFileSync(stateFile, JSON.stringify(state, null, 2));
  try {
    const todo = JOBS.filter((j) => (!only || j === only) && (force || !state.jobs![j]?.completedAt));
    state.lastRunAt = new Date().toISOString();
    if (!todo.length) {
      state.lastResult = "nothing to do (jobs complete)";
      log(state.lastResult);
      save();
      return;
    }
    const { up } = await checkOverpass(root);
    state.mirror = up[0] ?? null;
    if (!up.length) {
      state.lastResult = "skipped: no Overpass mirror reachable";
      log(state.lastResult);
      save();
      process.exitCode = 5;
      return;
    }
    log(`mirrors up: ${up.join(", ")}; running ${todo.join(", ")} (max ${maxMinutes} min each)`);
    let errored = false;
    for (const job of todo) {
      const t0 = new Date().toISOString();
      const { code, summary } = await runJob(job, maxMinutes);
      state.jobs![job] = { lastExit: code, lastRunAt: t0, completedAt: code === 0 ? new Date().toISOString() : state.jobs![job]?.completedAt ?? null, summary };
      log(`${job} exited ${code}${code === 2 ? " (fetch incomplete; will resume next run)" : ""} ${summary}`);
      if (code !== 0 && code !== 2) errored = true;
      save();
    }
    state.lastResult = errored ? "ran with errors" : "ran";
    save();
    if (errored) process.exitCode = 1;
  } finally {
    releaseLock();
  }
}

process.on("SIGINT", () => {
  releaseLock();
  process.exit(130);
});

main().catch((e) => {
  log(`crashed: ${e instanceof Error ? e.message : e}`);
  releaseLock();
  process.exitCode = 1;
});

