import { clientIpHash } from "@/lib/auth";
import { json, offlineLogin, preflight } from "@/lib/offline/auth";
import { clientIp, hit } from "@/lib/rate-limit";
import { ipKey } from "@/lib/security/ip";

export const dynamic = "force-dynamic";

/** Offline app sign-in: { identifier, mpin, deviceName } → { token, expiresAt, user }. Staff accounts only. */
export async function POST(req: Request) {
  const ip = await clientIp();
  if (!hit(`offline-login:${ipKey(ip)}`, 20, 15 * 60_000).ok) return json(req, { error: "Too many sign-in attempts. Try again in 15 minutes." }, 429, { "Retry-After": "900" });
  let b: Record<string, unknown>;
  try {
    b = (await req.json()) as Record<string, unknown>;
  } catch {
    return json(req, { error: "Invalid request." }, 400);
  }
  const r = await offlineLogin(String(b.identifier ?? "").slice(0, 254), String(b.mpin ?? "").trim(), String(b.deviceName ?? "").slice(0, 120), await clientIpHash());
  if (!r.ok) return json(req, { error: r.error, ...(r.code ? { code: r.code } : {}) }, r.status);
  return json(req, { token: r.token, expiresAt: r.expiresAt, user: r.user });
}
export const OPTIONS = preflight;
