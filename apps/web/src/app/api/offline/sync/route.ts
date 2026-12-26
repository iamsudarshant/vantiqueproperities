import { json, preflight, withOfflineUser } from "@/lib/offline/auth";
import { applyOps, MAX_OPS, type Op } from "@/lib/offline/ops";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Applies queued offline changes in order: { ops: Op[] } → { results }. Idempotent by opId. */
export function POST(req: Request) {
  return withOfflineUser(req, async (u) => {
    let body: { ops?: unknown };
    try {
      body = (await req.json()) as { ops?: unknown };
    } catch {
      return json(req, { error: "Invalid request." }, 400);
    }
    if (!Array.isArray(body.ops)) return json(req, { error: "ops must be a list." }, 400);
    if (body.ops.length > MAX_OPS) return json(req, { error: `Send at most ${MAX_OPS} changes at a time.` }, 400);
    const ops = body.ops.map((o) => (o && typeof o === "object" ? (o as Op) : ({ opId: "", type: "", data: {} } as Op)));
    return json(req, { results: await applyOps(u, ops) });
  });
}
export const OPTIONS = preflight;
