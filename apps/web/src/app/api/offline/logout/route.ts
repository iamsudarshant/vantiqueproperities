import { json, preflight, revokeDevice, withOfflineUser } from "@/lib/offline/auth";

export const dynamic = "force-dynamic";

/** Revokes this device's token. */
export function POST(req: Request) {
  return withOfflineUser(req, async (u) => {
    await revokeDevice(u.deviceId, u.id);
    return json(req, { ok: true });
  });
}
export const OPTIONS = preflight;
