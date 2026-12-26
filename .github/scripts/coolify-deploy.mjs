// Continuous deployment step (GitHub Actions → Coolify).
// Queues a deployment of the production app through Coolify's MCP endpoint, follows it until it
// finishes, and fails the job (printing the deploy log tail) if Coolify reports a failure.
//
// Env: COOLIFY_MCP_URL, COOLIFY_APP_UUID, COOLIFY_TOKEN (repository secret; Coolify API token with deploy +
// read:sensitive for the log tail). Optional: DEPLOY_TIMEOUT_MIN (default 25).
const { COOLIFY_MCP_URL: url, COOLIFY_APP_UUID: app, COOLIFY_TOKEN: token } = process.env;
const timeoutMin = Number(process.env.DEPLOY_TIMEOUT_MIN || 25);

if (!url || !app) throw new Error("COOLIFY_MCP_URL and COOLIFY_APP_UUID must be set");
if (!token) {
  console.error("::error::Repository secret COOLIFY_TOKEN is not set (Settings → Secrets and variables → Actions).");
  process.exit(1);
}

let id = 0;
async function call(name, args) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`Coolify ${name}: HTTP ${res.status}`);
  let body = await res.text();
  // Streamable HTTP may answer as an SSE stream: take the last "data:" line.
  if (body.startsWith("event:") || body.startsWith("data:")) {
    body = body.split("\n").filter((l) => l.startsWith("data:")).pop()?.slice(5) ?? "";
  }
  const msg = JSON.parse(body);
  if (msg.error) throw new Error(`Coolify ${name}: ${msg.error.message}`);
  const text = msg.result?.content?.[0]?.text ?? "";
  if (msg.result?.isError) throw new Error(`Coolify ${name}: ${text}`);
  return JSON.parse(text).data;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const queued = await call("deploy", { uuid: app, force: false });
const dep = queued.deployment_uuid;
if (!dep) throw new Error(`Coolify did not queue a deployment: ${JSON.stringify(queued)}`);
console.log(`Deployment queued: ${dep} (commit ${process.env.GITHUB_SHA ?? "HEAD"})`);

const deadline = Date.now() + timeoutMin * 60_000;
let status = "queued";
while (Date.now() < deadline) {
  await sleep(20_000);
  try {
    status = (await call("get_deployment", { uuid: dep })).status;
  } catch (e) {
    console.log(`status check failed (will retry): ${e.message}`);
    continue;
  }
  console.log(`${new Date().toISOString()} ${status}`);
  if (["finished", "failed", "cancelled", "cancelled-by-user"].includes(status)) break;
}

if (status === "finished") {
  console.log("Deployed: https://vantiqueproperties.com");
  process.exit(0);
}

try {
  const d = await call("get_deployment", { uuid: dep, include_log_summary: true, log_lines: 80 });
  console.log("---- Coolify deploy log (tail) ----\n" + (d.log_summary?.text ?? "(no log available)"));
} catch (e) {
  console.log(`(could not read the deploy log: ${e.message})`);
}
console.error(`::error::Coolify deployment ${dep} ended with status "${status}". The previous version stays live.`);
process.exit(1);
