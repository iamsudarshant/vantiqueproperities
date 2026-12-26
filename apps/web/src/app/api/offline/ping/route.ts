import { json, preflight } from "@/lib/offline/auth";

export const dynamic = "force-dynamic";

/** Offline app: "is this our server?" (Settings → Test connection). No auth, no data. */
export function GET(req: Request) {
  return json(req, { ok: true, app: "vantique-properties", api: 1, time: new Date().toISOString() });
}
export const OPTIONS = preflight;
