// Starts `next dev` on port 3100 and tees its output to <os tmp>/vpapp-e2e-dev-server.log (read by E2E tests).
import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
// Outside the project tree so the dev-server file watcher does not see it (avoids reload loops).
const logPath = path.join(os.tmpdir(), "vpapp-e2e-dev-server.log");
mkdirSync(path.dirname(logPath), { recursive: true });
const log = createWriteStream(logPath, { flags: "w" });

const nextBin = path.join(root, "node_modules", "next", "dist", "bin", "next");
// E2E_SERVER_MODE=start → production server (`next start`, requires a prior `next build`); default: `next dev`.
const mode = process.env.E2E_SERVER_MODE === "start" ? "start" : "dev";
const child = spawn(process.execPath, [nextBin, mode, "-p", "3100"], { cwd: root, env: process.env });
for (const s of [child.stdout, child.stderr]) {
  s.on("data", (d) => {
    process.stdout.write(d);
    log.write(d);
  });
}
const stop = () => child.kill();
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
child.on("exit", (code) => process.exit(code ?? 0));
