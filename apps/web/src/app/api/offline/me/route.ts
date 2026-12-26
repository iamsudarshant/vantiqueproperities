import { json, preflight, withOfflineUser } from "@/lib/offline/auth";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return withOfflineUser(req, async (u) =>
    json(req, { user: { id: u.id, name: u.name, role: u.role, email: u.email, phone: u.phone }, serverTime: new Date().toISOString() }),
  );
}
export const OPTIONS = preflight;
