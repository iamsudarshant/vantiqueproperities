"use client";

import dynamic from "next/dynamic";
import { usePathname, useSearchParams } from "next/navigation";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MapHandle } from "@/components/MapView";
import { ArrowCounterClockwise, CaretUp, Funnel, LockSimple, MagnifyingGlass, WarningCircle, WhatsappLogo, X } from "@/components/icons";
import { btn, EmptyState } from "@/components/ui";
import { useCompare } from "@/lib/compare-store";
import { bboxContains, bboxToString, filtersToParams, padBbox, parseFilters, sameView, type Bbox, type Filters } from "@/lib/filters";
import type { LocationFacets, MapPinCollection, ProjectCard } from "@/lib/projects";
import { activeFilters, FilterPanel, hasNonDefaultFilters, type AreaTree } from "./FilterPanel";
import { ResultCard } from "./ResultCard";
import { SaveSearchButton } from "./SaveSearchButton";
import { SearchBox } from "./SearchBox";
import { Sheet } from "./Sheet";

/**
 * MapLibre (~800 kB of JavaScript) loads after the page: the list and filters are usable first (perf 2026-11-18).
 * The placeholder has the map's size, so nothing shifts when it arrives.
 */
const MapView = dynamic(() => import("@/components/MapView").then((m) => m.MapView), {
  ssr: false,
  loading: () => (
    <div className="grid h-full w-full place-items-center bg-[#e9e3d7]" role="status">
      <span className="rounded-md bg-surface px-3 py-1.5 text-sm text-ink-2 shadow-sm">Loading map…</span>
    </div>
  ),
});

/** Filters do not depend on the hovered/selected pin: memoised so hovering never re-renders the panel (perf). */
const MemoFilterPanel = memo(FilterPanel);

/** capped "budget": the visitor's daily card budget is used up (lib/security/card-budget.ts): items are empty, total is real. */
export type ListData = { items: ProjectCard[]; total: number; located: number; page: number; pageSize: number; capped?: "budget" };

const fmt = (n: number) => n.toLocaleString("en-IN");
const prefersReducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const WHATSAPP = process.env.NEXT_PUBLIC_WHATSAPP_NUMBER;
/** The main map's maxBounds (MapView): padded pin boxes never go beyond them. */
const MAP_LIMIT: Bbox = [71.8, 17.8, 74.4, 21.0];

/** Query string for API calls: non-default filters, and an explicit empty status (= every status). */
function apiParams(f: Filters): URLSearchParams {
  const p = filtersToParams({ ...f, page: 1 });
  if (f.status.length === 0) p.set("status", "");
  return p;
}

export function Explorer({ initialList, areas, snapshot, initialFacets = null }: {
  initialList: ListData;
  areas: AreaTree;
  snapshot: string | null;
  /** Taluka / Locality / Village options for the server-rendered filters (when a district is chosen). */
  initialFacets?: LocationFacets | null;
}) {
  const pathname = usePathname();
  const sp = useSearchParams();
  const spStr = sp.toString();
  /**
   * The query string on screen. Our own URL writes (History API) apply here at once; a different value from
   * useSearchParams (a real navigation, e.g. a suggestion link to /?taluka=…) wins. Values we wrote ourselves are
   * never re-applied when the router reports them late, so a slow sync cannot undo a newer change.
   */
  const [urlState, setUrlState] = useState({ qs: spStr, seen: spStr, mine: [] as string[] });
  if (spStr !== urlState.seen) {
    setUrlState((u) => ({ ...u, seen: spStr, qs: u.mine.includes(spStr) ? u.qs : spStr }));
  }
  const qs = spStr !== urlState.seen && !urlState.mine.includes(spStr) ? spStr : urlState.qs;
  const filters = useMemo(() => parseFilters(new URLSearchParams(qs)), [qs]);
  const [list, setList] = useState<ListData>(initialList);
  const [more, setMore] = useState<ProjectCard[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [points, setPoints] = useState<MapPinCollection | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [sheet, setSheet] = useState<"none" | "filters" | "list">("none");
  const [listError, setListError] = useState(false);
  const [retry, setRetry] = useState(0);
  const mapRef = useRef<MapHandle>(null);
  const firstRender = useRef(true);
  const trayOpen = useCompare().length > 0;
  /** "Search as I move the map" (on by default; `follow=0` in the URL turns it off). */
  const follow = new URLSearchParams(qs).get("follow") !== "0";

  const apiQuery = useMemo(() => apiParams(filters).toString(), [filters]);
  // The query whose results are on screen (the first list was server-rendered for the initial query).
  const [loadedQuery, setLoadedQuery] = useState(apiQuery);
  const busy = loadedQuery !== apiQuery;

  /**
   * URL updates use the History API (perf 2026-11-18): no server round-trip, so a filter change no longer
   * re-renders the whole page on the server (the list comes from /api/projects). The map's #map= hash is kept.
   */
  const setUrl = useCallback(
    (p: URLSearchParams) => {
      // Only while this page is still the current one (2026-11-25): a map "moveend" firing just after a menu click
      // used to write "/" back over the new route and the click did nothing.
      if (window.location.pathname !== pathname) return;
      const qs = p.toString();
      setUrlState((u) => ({ ...u, qs, mine: [...u.mine.slice(-30), qs] }));
      window.history.replaceState(null, "", `${pathname}${qs ? `?${qs}` : ""}${window.location.hash}`);
    },
    [pathname],
  );
  const update = useCallback(
    (patch: Partial<Filters>) => {
      const next = { ...filters, ...patch, page: 1 };
      const p = apiParams(next);
      if (!follow) p.set("follow", "0");
      setUrl(p);
    },
    [filters, follow, setUrl],
  );
  const reset = useCallback(() => setUrl(new URLSearchParams(follow ? "" : "follow=0")), [follow, setUrl]);

  // Latest values for the map callbacks (stable identities, no stale closures).
  const latest = useRef({ filters, follow, update });
  useEffect(() => {
    latest.current = { filters, follow, update };
  }, [filters, follow, update]);

  // List: refetched whenever the filters (incl. the map area) change; the first one was server-rendered.
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    const ctrl = new AbortController();
    (async () => {
      try {
        const r = await fetch(`/api/projects?${apiQuery}`, { signal: ctrl.signal });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        setList((await r.json()) as ListData);
        setMore([]);
        setListError(false);
      } catch {
        if (ctrl.signal.aborted) return;
        setListError(true);
      }
      setLoadedQuery(apiQuery);
    })();
    return () => ctrl.abort();
  }, [apiQuery, retry]);

  // Map pins: slim pins for a padded box around the viewport, reloaded only when the view leaves that box or the
  // filters change (the map area itself never filters the pins: pins outside the view are simply not loaded).
  const pinsBase = useMemo(() => {
    const p = apiParams({ ...filters, view: null });
    p.set("slim", "1");
    return p.toString();
  }, [filters]);
  const loadedPins = useRef<{ base: string; box: Bbox } | null>(null);
  const pinsCtrl = useRef<AbortController | null>(null);
  const lastBounds = useRef<Bbox | null>(null);
  const loadPins = useCallback((bounds: Bbox, base: string) => {
    const lp = loadedPins.current;
    if (lp && lp.base === base && bboxContains(lp.box, bounds)) return;
    const box = padBbox(bounds, 0.5, MAP_LIMIT);
    pinsCtrl.current?.abort();
    const ctrl = new AbortController();
    pinsCtrl.current = ctrl;
    fetch(`/api/projects/map?${base}&view=${bboxToString(box)}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? (r.json() as Promise<MapPinCollection>) : null))
      .then((fc) => {
        if (!fc || ctrl.signal.aborted) return;
        loadedPins.current = { base, box };
        setPoints(fc);
      })
      .catch(() => {});
  }, []);
  const pinsBaseRef = useRef(pinsBase);
  useEffect(() => {
    pinsBaseRef.current = pinsBase;
    if (lastBounds.current) loadPins(lastBounds.current, pinsBase);
  }, [pinsBase, loadPins]);

  // "Show on map": the card opens once the map has moved there and that pin is loaded.
  const pendingOpen = useRef<number | null>(null);
  const tryOpen = useCallback(() => {
    const id = pendingOpen.current;
    if (id != null && mapRef.current?.openCard(id)) pendingOpen.current = null;
  }, []);
  useEffect(() => {
    tryOpen();
  }, [points, tryOpen]);

  const onViewChange = useCallback(
    (bounds: Bbox, user: boolean) => {
      lastBounds.current = bounds;
      loadPins(bounds, pinsBaseRef.current);
      tryOpen();
      const { filters: f, follow: on, update: up } = latest.current;
      // The list follows the map only when the person moved it (not on the first view or a "Show on map" fly-to).
      if (user && on && !sameView(f.view, bounds)) up({ view: bounds });
    },
    [loadPins, tryOpen],
  );

  const toggleFollow = (on: boolean) => {
    const p = apiParams({ ...filters, page: 1, view: on ? lastBounds.current : null });
    if (!on) p.set("follow", "0");
    setUrl(p);
  };

  // Dropdown options narrowed by the other filters: Taluka → Locality → Village for the chosen district, plus district,
  // status, type, completion-year and unit counts (lib/projects filterFacets).
  const facetQuery = useMemo(() => apiParams({ ...filters, view: null, bbox: null, sort: "relevance" }).toString(), [filters]);
  const [facetState, setFacetState] = useState<{ key: string; data: LocationFacets } | null>(initialFacets ? { key: facetQuery, data: initialFacets } : null);
  // Options for the current query; while the next ones load, the previous counts stay (no flicker) but the location
  // cascade waits for its own options.
  const facets = facetState?.key === facetQuery ? facetState.data : null;
  const lastFacets = facetState?.data ?? null;
  useEffect(() => {
    if (facetState?.key === facetQuery) return;
    const ctrl = new AbortController();
    fetch(`/api/projects/facets?${facetQuery}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? (r.json() as Promise<LocationFacets>) : null))
      .then((d) => {
        if (d) setFacetState({ key: facetQuery, data: d });
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [facetQuery, facetState?.key]);

  async function loadMore() {
    setLoadingMore(true);
    try {
      const next = list.page + 1 + more.length / list.pageSize;
      const p = new URLSearchParams(apiQuery);
      p.set("page", String(Math.floor(next)));
      const r = await fetch(`/api/projects?${p}`);
      if (r.ok) {
        const res = (await r.json()) as ListData;
        setMore((m) => [...m, ...res.items]);
      }
    } finally {
      setLoadingMore(false);
    }
  }

  const items = useMemo(() => [...list.items, ...more], [list.items, more]);
  const pending = list.total - list.located;
  const chips = useMemo(() => activeFilters(filters, areas, facets), [filters, areas, facets]);
  const canReset = hasNonDefaultFilters(filters);
  const inView = !!filters.view;

  // Stable card callback so memoised ResultCards skip re-rendering on hover/selection changes.
  const focusOnMap = useCallback((c: ProjectCard) => {
    if (c.lng != null && c.lat != null) {
      pendingOpen.current = c.id;
      mapRef.current?.flyTo(c.lng, c.lat, 16);
      setSelected(c.id);
      setSheet("none");
    }
  }, []);

  // Selecting a map point scrolls its card into view (desktop list).
  useEffect(() => {
    if (selected == null) return;
    const el = document.querySelector(`[data-project-id="${selected}"]`);
    el?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "nearest" });
  }, [selected]);

  const resultsHeader = (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-baseline gap-2">
            <p className="text-sm text-ink" data-results-count>
              <span className="text-lg font-semibold tabular-nums">{fmt(list.total)}</span> {inView ? "projects in this map area" : "projects"}
            </p>
            {busy && <span role="status" className="text-xs text-ink-3">updating…</span>}
          </div>
          {inView ? (
            <p className="text-xs text-ink-2">Only projects pinned inside the visible map. Projects with a pending location are not listed.</p>
          ) : (
            <p className="text-xs text-ink-2">
              <span className="tabular-nums">{fmt(list.located)}</span> on the map ·{" "}
              <span className="tabular-nums">{fmt(pending)}</span> location pending
            </p>
          )}
        </div>
        <SaveSearchButton queryString={apiQuery} />
      </div>
      <label className="tap -mx-1 flex w-fit items-center gap-2 rounded-md px-1 text-sm text-ink">
        <input type="checkbox" className="h-4 w-4 shrink-0 accent-accent" checked={follow} onChange={(e) => toggleFollow(e.target.checked)} data-follow-map />
        Search as I move the map
      </label>
      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={`Active filters (${chips.length})`}>
          <span className="mr-1 text-xs font-medium text-ink-2">
            Active filters <span className="tabular-nums">({chips.length})</span>
          </span>
          {chips.map((c) => (
            <button
              key={c.key}
              type="button"
              onClick={() => update(c.remove)}
              aria-label={`Remove filter: ${c.label}`}
              className={btn({ variant: "secondary", size: "sm", className: "h-7 max-w-full gap-1 rounded-full pl-2.5 pr-1.5 font-medium" })}
            >
              <span className="truncate">{c.label}</span>
              <X size={14} aria-hidden className="shrink-0 text-ink-2" />
            </button>
          ))}
          {canReset && (
            <button type="button" onClick={reset} className={btn({ variant: "ghost", size: "sm", className: "h-7 px-2 text-accent" })}>
              Reset
            </button>
          )}
        </div>
      )}
    </div>
  );

  const resultList = (
    <div className="space-y-3">
      {busy && !listError ? (
        <div aria-hidden className="space-y-3">
          {Array.from({ length: 4 }).map((_, i) => <SkeletonCard key={i} />)}
        </div>
      ) : listError ? (
        <EmptyState
          icon={WarningCircle}
          title="Results could not be loaded"
          action={<button type="button" onClick={() => setRetry((n) => n + 1)} className={btn({ variant: "secondary", size: "sm" })}>Try again</button>}
        >
          The server did not respond. Check your connection and try again.
        </EmptyState>
      ) : items.length === 0 && list.capped === "budget" && list.total > 0 ? (
        <EmptyState
          icon={LockSimple}
          title="Daily browsing limit reached"
          action={<a href="/consultation" className={btn({ variant: "primary", size: "sm" })}>Request a consultation</a>}
        >
          {fmt(list.total)} projects match, but this device has viewed its daily share of project cards. Come back tomorrow, or ask our advisors to shortlist for you.
        </EmptyState>
      ) : items.length === 0 ? (
        <EmptyState
          icon={MagnifyingGlass}
          title="No projects match these filters"
          action={
            canReset ? (
              <button type="button" onClick={reset} className={btn({ variant: "primary", size: "sm" })}>
                <ArrowCounterClockwise size={16} aria-hidden />
                Reset filters
              </button>
            ) : undefined
          }
        >
          Try removing a filter or widening the area.
        </EmptyState>
      ) : (
        <>
          {items.map((p) => (
            <div key={p.id} data-project-id={p.id}>
              <ResultCard
                p={p}
                selected={selected === p.id}
                onHover={setHover}
                onFocusMap={focusOnMap}
              />
            </div>
          ))}
          {items.length < list.total && (
            <button type="button" onClick={loadMore} disabled={loadingMore} className={btn({ variant: "secondary", size: "md", className: "w-full" })}>
              {loadingMore ? "Loading…" : <>Load more <span className="font-normal tabular-nums text-ink-2">({fmt(list.total - items.length)} remaining)</span></>}
            </button>
          )}
        </>
      )}
      <p className="pt-2 text-xs text-ink-3">
        Registry data: AskRera analysis of MahaRERA filings (CC BY 4.0){snapshot ? `, as of ${snapshot}` : ""}. Pins only where a location is verified or
        reviewed from OpenStreetMap; others are listed as “location pending”.
      </p>
    </div>
  );

  return (
    <div
      className={`grid h-[calc(100dvh-56px)] grid-cols-1 grid-rows-[minmax(0,1fr)] md:grid-cols-[280px_minmax(0,1fr)] xl:grid-cols-[300px_minmax(0,1fr)_400px] ${trayOpen ? "pb-16" : ""}`}
    >
      {/* Desktop filters */}
      <aside aria-label="Filters" className="hidden overflow-y-auto border-r border-line bg-surface px-4 py-5 md:block">
        <MemoFilterPanel f={filters} areas={areas} facets={facets} options={lastFacets?.filters ?? null} onChange={update} onReset={reset} />
      </aside>

      {/* Map */}
      <section aria-label="Map" className="relative min-h-0">
        {/* Search: on phones it stops short of the 2D/3D and Layers controls on the right. */}
        <div className="absolute left-3 right-[112px] top-3 z-10 sm:right-[156px] md:right-auto md:w-[min(420px,calc(100%-200px))]">
          <SearchBox key={filters.q} initial={filters.q} onSubmitText={(q) => update({ q })} />
          <button
            type="button"
            onClick={() => setSheet("filters")}
            aria-haspopup="dialog"
            className={btn({ variant: "secondary", size: "md", className: "mt-2 shadow-sm md:hidden" })}
          >
            <Funnel size={16} aria-hidden />
            Filters
            {chips.length > 0 && (
              <span className="grid h-5 min-w-5 place-items-center rounded-full bg-navy px-1 text-xs tabular-nums text-on-accent">
                {chips.length}
                <span className="sr-only"> active</span>
              </span>
            )}
          </button>
        </div>

        <MapView
          ref={mapRef}
          points={points}
          selectedId={selected}
          highlightId={hover}
          onSelect={setSelected}
          onViewChange={onViewChange}
          legendClassName="left-3 bottom-[112px] xl:bottom-10"
          className="max-xl:[&_.maplibregl-ctrl-bottom-left]:bottom-[76px]! max-xl:[&_.maplibregl-ctrl-bottom-right]:bottom-[76px]!"
        />

        {/* Mobile / tablet: collapsed results bar (opens the results sheet). */}
        <button
          type="button"
          onClick={() => setSheet("list")}
          aria-haspopup="dialog"
          className={`absolute bottom-3 left-3 z-10 flex items-center justify-between gap-3 rounded-lg border border-line bg-surface px-4 py-2.5 text-left shadow-sm transition-colors duration-150 hover:bg-surface-2 xl:hidden ${WHATSAPP ? "right-[76px]" : "right-3"}`}
        >
          <span className="min-w-0">
            <span className="block text-sm text-ink">
              <span className="font-semibold tabular-nums">{fmt(list.total)}</span> {inView ? "in this map area" : "projects"}
              {busy && <span className="ml-2 text-xs text-ink-3">updating…</span>}
            </span>
            <span className="block truncate text-xs text-ink-2">
              {inView ? "Move or zoom the map to update" : <><span className="tabular-nums">{fmt(list.located)}</span> on the map · <span className="tabular-nums">{fmt(pending)}</span> location pending</>}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-1 text-sm font-semibold text-accent">
            Show list
            <CaretUp size={16} aria-hidden />
          </span>
        </button>
      </section>

      {/* Desktop results */}
      <aside aria-label="Results" className="hidden overflow-y-auto border-l border-line bg-surface-2 xl:block">
        <div className="sticky top-0 z-10 border-b border-line bg-surface-2 px-4 pb-3 pt-4">{resultsHeader}</div>
        <div className="p-4">{resultList}</div>
      </aside>

      {/* Mobile sheets */}
      {sheet === "filters" && (
        <Sheet
          title="Filters"
          onClose={() => setSheet("none")}
          className="md:hidden"
          footer={
            <div className="flex items-center gap-2">
              <button type="button" onClick={reset} disabled={!canReset} className={btn({ variant: "ghost", size: "md" })}>
                <ArrowCounterClockwise size={16} aria-hidden />
                Reset
              </button>
              <button type="button" onClick={() => setSheet("none")} className={btn({ variant: "primary", size: "md", className: "flex-1" })}>
                {busy ? "Updating…" : <>Show <span className="tabular-nums">{fmt(list.total)}</span> projects</>}
              </button>
            </div>
          }
        >
          <div className="bg-surface p-4">
            <MemoFilterPanel f={filters} areas={areas} facets={facets} options={lastFacets?.filters ?? null} onChange={update} onReset={reset} showHeader={false} />
          </div>
        </Sheet>
      )}
      {sheet === "list" && (
        <Sheet title="Results" onClose={() => setSheet("none")} className="xl:hidden">
          <div className="sticky top-0 z-10 border-b border-line bg-surface-2 px-4 pb-3 pt-3">{resultsHeader}</div>
          <div className="p-4">{resultList}</div>
        </Sheet>
      )}

      {WHATSAPP && <WhatsAppFab number={WHATSAPP} raised={trayOpen} />}
      {/* CompareTray is rendered once in the root layout (all public pages). */}
    </div>
  );
}

function SkeletonCard() {
  return (
    <div className="rounded-lg border border-line bg-surface p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="h-5 w-3/5 animate-pulse rounded bg-surface-3 motion-reduce:animate-none" />
        <div className="h-5 w-16 animate-pulse rounded-full bg-surface-3 motion-reduce:animate-none" />
      </div>
      <div className="mt-2 h-4 w-2/5 animate-pulse rounded bg-surface-3 motion-reduce:animate-none" />
      <div className="mt-1.5 h-4 w-1/3 animate-pulse rounded bg-surface-3 motion-reduce:animate-none" />
      <div className="mt-3 h-12 animate-pulse rounded-md bg-surface-3 motion-reduce:animate-none" />
      <div className="mt-3 flex justify-end gap-2 border-t border-line pt-3">
        <div className="h-8 w-24 animate-pulse rounded-md bg-surface-3 motion-reduce:animate-none" />
        <div className="h-8 w-24 animate-pulse rounded-md bg-surface-3 motion-reduce:animate-none" />
      </div>
    </div>
  );
}

function WhatsAppFab({ number, raised }: { number: string; raised: boolean }) {
  return (
    <a
      href={`https://wa.me/${number.replace(/\D/g, "")}?text=${encodeURIComponent("Hi, I'd like to know more about a project on Vantique Properties.")}`}
      target="_blank"
      rel="noopener"
      aria-label="Chat on WhatsApp"
      className={`tap fixed right-4 z-40 grid h-12 w-12 place-items-center rounded-full bg-verified text-on-accent shadow-lg transition-colors duration-150 hover:bg-verified/90 ${raised ? "bottom-[84px] xl:bottom-[88px]" : "bottom-5 xl:bottom-6"}`}
    >
      <WhatsappLogo size={24} weight="fill" aria-hidden />
    </a>
  );
}
