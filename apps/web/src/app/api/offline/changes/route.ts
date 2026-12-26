import { json, preflight, withOfflineUser } from "@/lib/offline/auth";
import { changesAfter } from "@/lib/offline/bundle";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Change feed of project data after `after` (a sequence number), at most `limit` (1–500) projects per page. */
export function GET(req: Request) {
  return withOfflineUser(req, async () => {
    const url = new URL(req.url);
    const after = Number(url.searchParams.get("after") ?? 0);
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") ?? 200) || 200));
    if (!Number.isSafeInteger(after) || after < 0) return json(req, { error: "Invalid cursor." }, 400);
    return json(req, await changesAfter(after, limit));
  });
}
export const OPTIONS = preflight;
