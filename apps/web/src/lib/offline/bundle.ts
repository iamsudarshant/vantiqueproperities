import "server-only";
import { query } from "../db";
import { listContacts } from "../field/contacts";
import { listProjectMedia } from "../field/media-store";
import { getPossession } from "../field/possession";
import { getProject, type ProjectDetail } from "../projects";
import { isAreaPin } from "../area-pin";

/**
 * Project data for the offline staff app (docs/OFFLINE_SYNC_API.md): the public-shape ProjectDetail plus a `staff`
 * block (possession dates, configurations with asking AND sellable prices and their ids, site contacts, media with
 * ids). Staff only: callers must have authenticated an agent / editor / admin. Also used by
 * offline-app/scripts/export-data.ts for the snapshot bundled in the APK.
 */

export type StaffConfiguration = {
  id: number; label: string; configType: "standard" | "converted" | "jodi"; unitType: string | null; convertedFrom: string | null; jodiUnits: string[];
  customLabel: string | null; carpetMin: number | null; carpetMax: number | null; askingPrice: number | null; sellablePrice: number | null;
  unitsAvailable: number | null; notes: string | null;
};

export type StaffBlock = {
  possessionDate: string | null;
  softPossessionDate: string | null;
  configurations: StaffConfiguration[];
  contacts: Array<{ id: number; role: string; name: string; designation: string | null; phone: string | null; altPhone: string | null; email: string | null; notes: string | null; isPrimary: boolean }>;
  media: Array<{ id: number; kind: string; role: string; title: string | null; url: string | null; posterUrl: string | null; isCover: boolean; status: "ready" | "processing" | "failed" }>;
  updatedAt: string;
};

export type ProjectBundle = ProjectDetail & { staff: StaffBlock };

const n = (v: unknown) => (v == null ? null : Number(v));

export async function offlineStaffBlock(projectId: number): Promise<StaffBlock> {
  const [possession, configs, contacts, media, [upd]] = await Promise.all([
    getPossession(projectId),
    query<{
      id: number; label: string; config_type: "standard" | "converted" | "jodi"; unit_type: string | null; converted_from: string | null; jodi_units: string | null;
      carpet_sqft_min: number | null; carpet_sqft_max: number | null; asking: number | null; sellable_price_inr: number | null; units_available: number | null; notes: string | null;
    }>(
      `SELECT id, label, config_type, unit_type, converted_from, jodi_units, carpet_sqft_min, carpet_sqft_max,
              COALESCE(asking_price_inr, price_min_inr, price_max_inr) asking, sellable_price_inr, units_available, notes
         FROM project_configurations WHERE project_id = ? ORDER BY config_type = 'jodi', bedrooms, label`,
      [projectId],
    ),
    listContacts(projectId),
    listProjectMedia(projectId),
    query<{ at: string }>("SELECT DATE_FORMAT(updated_at, '%Y-%m-%dT%H:%i:%sZ') at FROM projects WHERE id = ?", [projectId]),
  ]);
  return {
    possessionDate: possession.possessionDate,
    softPossessionDate: possession.softPossessionDate,
    configurations: configs.map((c) => {
      // A free-text label (no structured unit type and not a jodi) is a custom label.
      const custom = c.config_type === "standard" && !c.unit_type ? c.label : null;
      return {
        id: Number(c.id), label: c.label, configType: c.config_type, unitType: c.unit_type, convertedFrom: c.converted_from,
        jodiUnits: c.jodi_units ? c.jodi_units.split("+").filter(Boolean) : [], customLabel: custom,
        carpetMin: n(c.carpet_sqft_min), carpetMax: n(c.carpet_sqft_max), askingPrice: n(c.asking), sellablePrice: n(c.sellable_price_inr),
        unitsAvailable: n(c.units_available), notes: c.notes,
      };
    }),
    contacts: contacts.map((c) => ({ id: c.id, role: c.role, name: c.name, designation: c.designation, phone: c.phone, altPhone: c.altPhone, email: c.email, notes: c.notes, isPrimary: c.isPrimary })),
    media: media.map((m) => ({ id: m.id, kind: m.kind, role: m.role, title: m.title, url: m.url, posterUrl: m.posterUrl, isCover: m.isPrimary, status: m.status })),
    updatedAt: upd?.at ?? new Date().toISOString(),
  };
}

/** One compact row of data/index.json (keys documented in docs/OFFLINE_SYNC_API.md). Pure. */
export function offlineIndexRow(p: ProjectDetail, staff?: Pick<StaffBlock, "configurations"> | null, cover?: string | null, logo?: string | null) {
  const asks = (staff?.configurations ?? []).map((c) => c.askingPrice).filter((v): v is number => v != null);
  return {
    id: p.id, s: p.slug, n: p.name, st: p.status, t: p.projectType, d: p.developer, di: p.district, ta: p.taluka,
    pin: p.pincode, c: p.completion, u: p.totalUnits, // An area pin has no label offline, so it is left out like a pending one.
    ...(isAreaPin(p.locationAccuracyM) && p.locationStatus !== "verified" ? { ls: "pending" as const, lat: null, lng: null } : { ls: p.locationStatus, lat: p.lat, lng: p.lng }), r: p.reraIds,
    pm: p.priceMin, px: p.priceMax, pc: p.priceConfidence, a: p.address,
    img: cover !== undefined ? cover : p.media.find((m) => m.kind === "image")?.url ?? null,
    ini: p.badge.ini, logo: logo !== undefined ? logo : p.badge.logo,
    ap: asks.length ? Math.min(...asks) : null,
  };
}

export async function offlineBundle(slug: string): Promise<ProjectBundle | null> {
  const p = await getProject(slug, { withNearby: false });
  if (!p) return null;
  return { ...p, staff: await offlineStaffBlock(p.id) };
}

/** Highest change sequence: the bundled snapshot records it so the app pulls only later changes. */
export async function currentChangeCursor(): Promise<number> {
  const [r] = await query<{ s: number | null }>("SELECT MAX(seq) s FROM project_changes");
  return Number(r?.s ?? 0);
}

export type ChangeItem = { id: number; removed: true } | { id: number; removed: false; index: ReturnType<typeof offlineIndexRow>; detail: ProjectBundle };

/**
 * Projects changed after `after` (distinct, oldest change first), at most `limit`. Each comes with its CURRENT data;
 * unpublished or merged projects come back as removed. `cursor` is the highest sequence covered.
 */
export async function changesAfter(after: number, limit: number): Promise<{ cursor: number; more: boolean; projects: ChangeItem[] }> {
  const rows = await query<{ project_id: number; seq: number }>(
    `SELECT project_id, MAX(seq) seq FROM project_changes WHERE seq > ? GROUP BY project_id ORDER BY seq LIMIT ?`,
    [after, limit + 1],
  );
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  if (!page.length) return { cursor: after, more: false, projects: [] };
  // Rows are ordered by each project's latest change, so every project whose latest change is <= the last row's
  // sequence is in this page. Using that (not MAX(seq) read later) means a change made meanwhile is never skipped.
  const cursor = Number(page[page.length - 1].seq);
  const ids = page.map((r) => Number(r.project_id));
  const meta = await query<{ id: number; slug: string; is_published: number }>(`SELECT id, slug, is_published FROM projects WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
  const byId = new Map(meta.map((m) => [Number(m.id), m]));
  const projects: ChangeItem[] = [];
  for (const id of ids) {
    const m = byId.get(id);
    if (!m || !Number(m.is_published)) {
      projects.push({ id, removed: true });
      continue;
    }
    const detail = await offlineBundle(m.slug);
    if (!detail) projects.push({ id, removed: true });
    else projects.push({ id, removed: false, index: offlineIndexRow(detail, detail.staff), detail });
  }
  return { cursor: Math.max(cursor, after), more, projects };
}
