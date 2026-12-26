import "server-only";
import type { SessionUser } from "./auth";
import { formatProjectAddress, type ReraAddress } from "./address";
import { developerInitials } from "./map-badge";
import { projectBadges, reraAddresses } from "./projects";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "18 Nov 2026" in IST. */
export function istDate(d = new Date()): string {
  const ist = new Date(d.getTime() + 5.5 * 3600_000);
  return `${ist.getUTCDate()} ${MONTHS[ist.getUTCMonth()]} ${ist.getUTCFullYear()}`;
}

export function filedAddress(r: ReraAddress | null | undefined): string | null {
  if (!r) return null;
  const parts = [r.street, r.locality, r.village, r.taluka, r.district, r.pincode].map((x) => (x ?? "").trim()).filter((x) => x && !/^(na|null)$/i.test(x));
  return parts.length ? parts.join(", ") : null;
}

export type PinEditorData = {
  badge: { ini: string; logo: string | null };
  reraAddress: string | null;
  reraFiled: string | null;
  defaultEvidence: string;
};

/** Server-side props for <PinEditor> for several projects at once (badge, MahaRERA address, default evidence). */
export async function pinEditorData(
  projects: Array<{ id: number; name: string; developer?: string | null; pincode?: string | null }>,
  user: SessionUser,
): Promise<Map<number, PinEditorData>> {
  const ids = projects.map((p) => p.id);
  const [badges, addrs] = await Promise.all([projectBadges(ids), reraAddresses(ids)]);
  const byId = new Map(badges.map((b) => [b.projectId, b]));
  const who = user.fullName?.trim() || user.label;
  const out = new Map<number, PinEditorData>();
  for (const p of projects) {
    const b = byId.get(p.id);
    const r = addrs.get(p.id) ?? null;
    out.set(p.id, {
      badge: b ? { ini: b.ini, logo: b.logo } : { ini: developerInitials(p.developer ?? null, p.name), logo: null },
      reraAddress: r ? formatProjectAddress({ rera: r, pincode: p.pincode ?? null }) : null,
      reraFiled: filedAddress(r),
      defaultEvidence: `Pinned on map by ${who} on ${istDate()}`,
    });
  }
  return out;
}
