import type { Metadata } from "next";
import { unstable_cache } from "next/cache";
import { Suspense } from "react";
import { preconnect } from "react-dom";
import { Explorer } from "@/components/explore/Explorer";
import type { AreaTree } from "@/components/explore/FilterPanel";
import { accessResolver, listFields, publicFilters, redactCards } from "@/lib/access";
import { consumeCardBudget } from "@/lib/security/card-budget";
import { getCurrentUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { parseFilters } from "@/lib/filters";
import { listProjects, locationFacets } from "@/lib/projects";
import { pageMeta } from "@/lib/seo/page-meta";

export const dynamic = "force-dynamic";

export const metadata: Metadata = pageMeta({
  title: { absolute: "Vantique Properties | RERA-registered projects in Mumbai, Thane, Navi Mumbai, Palghar & Raigad" },
  description:
    "Explore MahaRERA-registered real-estate projects across Mumbai, Thane, Navi Mumbai, Palghar and Raigad on a map, with sources and verification dates on every fact.",
  alternates: { canonical: "/" },
});

/**
 * District / taluka tree with ongoing-project counts. Perf 2026-11-18: one GROUP BY instead of a correlated
 * COUNT per area (that took ~5 s on 22,674 projects, on every page view), and cached for 10 minutes (public data;
 * tag "explore" can be revalidated after imports).
 */
const areaTree = unstable_cache(
  async (): Promise<AreaTree> => {
    const [areas, counts] = await Promise.all([
      query<{ id: number; parent_id: number | null; level: string; name: string; slug: string }>(
        `SELECT a.id, a.parent_id, a.level, a.name, a.slug FROM geo_areas a
          WHERE a.is_published = 1 AND a.level IN ('district','taluka','ward','market_zone') ORDER BY a.sort_order, a.name`,
      ),
      query<{ district_id: number | null; taluka_id: number | null; n: number }>(
        `SELECT district_id, taluka_id, COUNT(*) n FROM projects
          WHERE is_published = 1 AND derived_status IN ('ongoing','ongoing_extended') GROUP BY district_id, taluka_id`,
      ),
    ]);
    const byArea = new Map<number, number>();
    for (const c of counts) {
      const n = Number(c.n);
      if (c.district_id != null) byArea.set(Number(c.district_id), (byArea.get(Number(c.district_id)) ?? 0) + n);
      // Same as the old "district_id = a.id OR taluka_id = a.id": a taluka counts its own projects.
      if (c.taluka_id != null && c.taluka_id !== c.district_id) byArea.set(Number(c.taluka_id), (byArea.get(Number(c.taluka_id)) ?? 0) + n);
    }
    const n = (id: number) => byArea.get(Number(id)) ?? 0;
    return {
      districts: areas.filter((r) => r.level === "district").map((d) => ({
        name: d.name, slug: d.slug, activeProjects: n(d.id),
        children: areas.filter((c) => c.parent_id === d.id && (c.level === "taluka" || c.level === "ward")).map((c) => ({ name: c.name, slug: c.slug, level: c.level, activeProjects: n(c.id) })),
      })),
      zones: areas.filter((r) => r.level === "market_zone").map((z) => ({ name: z.name, slug: z.slug })),
    };
  },
  ["explore-area-tree-v2"],
  { revalidate: 600, tags: ["explore"] },
);

const snapshotDate = unstable_cache(
  async () => (await query<{ s: string | null }>("SELECT DATE_FORMAT(MAX(snapshot_as_of), '%d %b %Y') s FROM rera_registrations"))[0]?.s ?? null,
  ["explore-snapshot-date"],
  { revalidate: 600, tags: ["explore"] },
);

export default async function ExplorePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Map styles, tiles and glyphs come from OpenFreeMap: open the connection while the page is still loading.
  preconnect("https://tiles.openfreemap.org", { crossOrigin: "anonymous" });
  // Public visitors: cards redacted and filters on locked values dropped by the public-access policy (lib/access).
  const user = await getCurrentUser();
  const access = await accessResolver(user);
  const f = publicFilters(parseFilters(await searchParams), access);
  const [list, areas, snap, facets] = await Promise.all([
    listProjects({ ...f, page: 1 }),
    areaTree(),
    snapshotDate(),
    locationFacets(f, { hideAddress: !listFields(access).address, allow: { type: listFields(access).type, completion: listFields(access).completion, units: listFields(access).units } }),
  ]);
  // The first page counts toward a public visitor's daily card budget (lib/security/card-budget.ts) like /api/projects.
  const withinBudget = access.staff || (await consumeCardBudget(user, list.items.length, "/")).ok;
  const initialList = withinBudget ? { ...list, items: redactCards(list.items, access) } : { ...list, items: [], capped: "budget" as const };
  return (
    <main>
      <h1 className="sr-only">Explore RERA-registered projects across the Mumbai Metropolitan Region</h1>
      <Suspense>
        <Explorer initialList={initialList} areas={areas} snapshot={snap} initialFacets={facets} pinScope={access.staff && user ? `s${user.id}` : "p"} />
      </Suspense>
    </main>
  );
}
