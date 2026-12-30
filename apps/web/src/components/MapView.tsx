"use client";

import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import "./map.css";
import { btn, sectionLabelCls } from "@/components/ui";
import type { Bbox } from "@/lib/filters";
import type { MapFeatureCollection, MapPinCollection } from "@/lib/projects";
import { approximateLabel } from "@/lib/address";
import { allSameSpot, developerInitials, isSelfServed, repScore, REP_BASE, stackAt, stackSizes, type LngLat } from "@/lib/map-badge";
import { ArrowSquareOut, ArrowsClockwise, CaretDown, CaretUp, Cube, Info, MapTrifold, Stack, WarningCircle, X } from "./icons";
import { optimizedSrc } from "@/lib/image-url";
import { hasConsent } from "@/lib/consent";

// MapLibre 6 + Next bundling: serve the self-contained worker same-origin (copied at install time).
maplibregl.setWorkerUrl("/vendor/maplibre/maplibre-gl-worker.mjs");

/**
 * Opening view (owner request 2026-12-26, was central Mumbai at zoom 10.37): the whole MMR, Palghar (north) to
 * Raigad (south), Mumbai City and Suburban, Thane. [west, south, east, north].
 */
const DEFAULT_BOUNDS: [[number, number], [number, number]] = [
  [72.62, 18.38],
  [73.55, 20.15],
];

// Free basemaps (OpenFreeMap: OpenMapTiles schema, OSM data - free incl. commercial use, no key).
const OFM = "https://tiles.openfreemap.org/styles/";
// Satellite: default = EOX Sentinel-2 cloudless 2016 (CC BY 4.0, ~10 m resolution - area context, not individual
// buildings). Plug a licensed higher-resolution provider in via NEXT_PUBLIC_SATELLITE_TILES (+ _ATTRIBUTION, _MAXZOOM).
const SAT_TILES = process.env.NEXT_PUBLIC_SATELLITE_TILES || "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg";
const SAT_ATTR =
  process.env.NEXT_PUBLIC_SATELLITE_ATTRIBUTION ||
  '<a href="https://s2maps.eu" target="_blank" rel="noopener">Sentinel-2 cloudless 2016</a> by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2016), CC BY 4.0';
const SAT_MAXZOOM = Number(process.env.NEXT_PUBLIC_SATELLITE_MAXZOOM || 14);

function satelliteStyle(): maplibregl.StyleSpecification {
  const nameExpr: maplibregl.ExpressionSpecification = ["coalesce", ["get", "name:en"], ["get", "name:latin"], ["get", "name"]];
  return {
    version: 8,
    glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
    sources: {
      satellite: { type: "raster", tiles: [SAT_TILES], tileSize: 256, maxzoom: SAT_MAXZOOM, attribution: SAT_ATTR },
      // Vector data on top (roads + labels = "hybrid"), and buildings for the 3D view.
      openmaptiles: { type: "vector", url: "https://tiles.openfreemap.org/planet", attribution: "© OpenMapTiles © OpenStreetMap contributors" },
    },
    layers: [
      { id: "satellite", type: "raster", source: "satellite" },
      { id: "sat-roads", type: "line", source: "openmaptiles", "source-layer": "transportation", minzoom: 10,
        filter: ["in", ["get", "class"], ["literal", ["motorway", "trunk", "primary", "secondary"]]],
        paint: { "line-color": "rgba(255,255,255,0.55)", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.5, 16, 3] } },
      { id: "sat-road-names", type: "symbol", source: "openmaptiles", "source-layer": "transportation_name", minzoom: 13,
        layout: { "symbol-placement": "line", "text-field": nameExpr, "text-size": 11, "text-font": ["Noto Sans Regular"] },
        paint: { "text-color": "#ffffff", "text-halo-color": "rgba(0,0,0,0.7)", "text-halo-width": 1.5 } },
      { id: "sat-places", type: "symbol", source: "openmaptiles", "source-layer": "place",
        layout: { "text-field": nameExpr, "text-size": ["interpolate", ["linear"], ["zoom"], 8, 11, 14, 14], "text-font": ["Noto Sans Bold"] },
        paint: { "text-color": "#ffffff", "text-halo-color": "rgba(0,0,0,0.75)", "text-halo-width": 1.5 } },
    ],
  };
}

type BasemapId = "classic" | "light" | "streets" | "bright" | "dark" | "fiord" | "satellite";

/**
 * "Classic": OpenFreeMap Liberty recoloured into a warm, low-contrast palette (sand land, blue water, grey 3D
 * buildings) so project pins stand out. Applied with setPaintProperty after the style loads (no extra download).
 */
const SAND: Record<string, Record<string, unknown>> = {
  background: { "background-color": "#e9e3d7" },
  park: { "fill-color": "#d3dbbf", "fill-opacity": 0.7 },
  park_outline: { "line-color": "#d3dbbf" },
  landcover_wood: { "fill-color": "#cfd8b6", "fill-opacity": 0.55 },
  landcover_grass: { "fill-color": "#d6dcc0", "fill-opacity": 0.6 },
  landcover_sand: { "fill-color": "#efe6cf" },
  landuse_pitch: { "fill-color": "#dadcc4" },
  landuse_track: { "fill-color": "#dadcc4" },
  landuse_cemetery: { "fill-color": "#d9dcc6" },
  landuse_hospital: { "fill-color": "#eadfd9" },
  landuse_school: { "fill-color": "#e6e0cf" },
  water: { "fill-color": "#5f9fc6" },
  waterway_river: { "line-color": "#5f9fc6" },
  waterway_other: { "line-color": "#5f9fc6" },
  waterway_tunnel: { "line-color": "#7fb2d1" },
  aeroway_fill: { "fill-color": "#dfd9cc" },
  aeroway_runway: { "line-color": "#f4f0e8" },
  aeroway_taxiway: { "line-color": "#f4f0e8" },
  building: { "fill-color": "#d6d1c7" },
  "building-3d": { "fill-extrusion-color": "#c7c4be", "fill-extrusion-opacity": 0.92 },
  water_name_point_label: { "text-color": "#e9f3fa", "text-halo-color": "rgba(41,92,128,0.6)" },
  water_name_line_label: { "text-color": "#e9f3fa", "text-halo-color": "rgba(41,92,128,0.6)" },
  waterway_line_label: { "text-color": "#2f6f99", "text-halo-color": "rgba(233,227,215,0.8)" },
  "highway-name-path": { "text-color": "#8a7f6d", "text-halo-color": "#e9e3d7" },
  "highway-name-minor": { "text-color": "#6d665a", "text-halo-color": "#f3efe7" },
  "highway-name-major": { "text-color": "#5b5448", "text-halo-color": "#f3efe7" },
};
const SAND_ROAD_FILL = "#fbf8f2";
const SAND_MAJOR_FILL = "#f6efe1";
const SAND_CASING = "#d4cab8";
const SAND_RAIL = "#b8ad99";

function applyClassicPalette(map: maplibregl.Map) {
  const set = (id: string, prop: string, v: unknown) => {
    try {
      map.setPaintProperty(id, prop as Parameters<maplibregl.Map["setPaintProperty"]>[1], v as never);
    } catch {
      // layer/prop not in this style version - skip
    }
  };
  for (const layer of map.getStyle().layers) {
    const id = layer.id;
    const custom = SAND[id];
    if (custom) {
      for (const [k, v] of Object.entries(custom)) set(id, k, v);
      continue;
    }
    if (layer.type === "line" && "source-layer" in layer && layer["source-layer"] === "transportation") {
      if (/casing/.test(id)) set(id, "line-color", SAND_CASING);
      else if (/rail/.test(id)) set(id, "line-color", SAND_RAIL);
      else if (/motorway|trunk|primary|secondary|tertiary|link/.test(id)) set(id, "line-color", SAND_MAJOR_FILL);
      else set(id, "line-color", SAND_ROAD_FILL);
    }
    if (layer.type === "symbol" && "source-layer" in layer && layer["source-layer"] === "place") {
      set(id, "text-color", "#3a372f");
      set(id, "text-halo-color", "rgba(239,234,224,0.9)");
    }
    if (layer.type === "symbol" && "source-layer" in layer && layer["source-layer"] === "poi") {
      set(id, "text-color", "#6b6457");
      set(id, "text-halo-color", "#efeadf");
      set(id, "icon-opacity", 0.75);
    }
    if (layer.type === "line" && "source-layer" in layer && layer["source-layer"] === "boundary") set(id, "line-color", "#a39a8a");
  }
}
const BASEMAPS: Array<{ id: BasemapId; label: string; dark: boolean; style: () => string | maplibregl.StyleSpecification }> = [
  { id: "classic", label: "Classic (sand, 3D buildings)", dark: false, style: () => `${OFM}liberty` },
  { id: "light", label: "Light", dark: false, style: () => process.env.NEXT_PUBLIC_MAP_STYLE_URL || `${OFM}positron` },
  { id: "streets", label: "Streets (detailed)", dark: false, style: () => `${OFM}liberty` },
  { id: "bright", label: "Bright", dark: false, style: () => `${OFM}bright` },
  { id: "dark", label: "Dark", dark: true, style: () => `${OFM}dark` },
  { id: "fiord", label: "Fiord (blue)", dark: true, style: () => `${OFM}fiord` },
  { id: "satellite", label: process.env.NEXT_PUBLIC_SATELLITE_TILES ? "Satellite" : "Satellite (2016, 10 m)", dark: true, style: satelliteStyle },
];
const BASEMAP_KEY = "vp.basemap.v1";
function storedBasemap(): BasemapId {
  try {
    const v = window.localStorage.getItem(BASEMAP_KEY);
    return BASEMAPS.some((b) => b.id === v) ? (v as BasemapId) : "classic";
  } catch {
    return "classic";
  }
}

/** Street-level imagery is link-out only (Street View may not be embedded outside Google's APIs; Mapillary is open). */
export function streetLevelLinks(lat: number, lng: number) {
  const la = lat.toFixed(6), ln = lng.toFixed(6);
  return [
    { label: "Mapillary", href: `https://www.mapillary.com/app/?lat=${la}&lng=${ln}&z=17` },
    { label: "Google Street View", href: `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${la},${ln}` },
    { label: "OpenStreetMap", href: `https://www.openstreetmap.org/?mlat=${la}&mlon=${ln}#map=18/${la}/${ln}` },
  ];
}

// Free, keyless open data: AWS Open Data "Terrain Tiles" (Terrarium encoding).
const TERRAIN_SOURCE: maplibregl.RasterDEMSourceSpecification = {
  type: "raster-dem",
  tiles: ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"],
  encoding: "terrarium",
  tileSize: 256,
  maxzoom: 15,
  attribution:
    '<a href="https://registry.opendata.aws/terrain-tiles/" target="_blank" rel="noopener">Terrain Tiles</a> (Mapzen, AWS Open Data)',
};

const BUILDINGS_3D: maplibregl.FillExtrusionLayerSpecification = {
  id: "vp-3d-buildings",
  type: "fill-extrusion",
  source: "openmaptiles",
  "source-layer": "building",
  minzoom: 13,
  paint: {
    "fill-extrusion-color": ["interpolate", ["linear"], ["coalesce", ["get", "render_height"], 0], 0, "#e3e6ec", 40, "#cfd5df", 120, "#b4bdcc"],
    "fill-extrusion-height": ["interpolate", ["linear"], ["zoom"], 13, 0, 14, ["coalesce", ["get", "render_height"], 3]],
    "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
    "fill-extrusion-opacity": 0.85,
  },
};

// Pin colours mirror the --pin-* tokens in globals.css (MapLibre paint cannot read CSS variables).
const STATUS_COLOR: maplibregl.ExpressionSpecification = [
  "match", ["get", "status"],
  "ongoing", "#12706f",
  "ongoing_extended", "#b5651d",
  "completed", "#2d5e9e",
  "#857f72",
];

const STATUS_LABEL_EXPR: maplibregl.ExpressionSpecification = [
  "match", ["get", "status"],
  "ongoing", "Ongoing",
  "ongoing_extended", "Ongoing (extended)",
  "completed", "Completed",
  "Lapsed / other",
];

/** Legend rows: colour is always paired with text. */
const LEGEND: Array<{ label: string; swatch: string }> = [
  { label: "Ongoing", swatch: "bg-pin-ongoing" },
  { label: "Ongoing (extended)", swatch: "bg-pin-extended" },
  { label: "Completed", swatch: "bg-pin-completed" },
  { label: "Lapsed / other", swatch: "bg-pin-other" },
];

// Infra point layers (Wikidata, CC0). Colours are the map's existing infra palette.
const INFRA_POINTS = [
  { code: "metro_station", label: "Metro stations", color: "#7b2cbf" },
  { code: "rail_station", label: "Railway stations", color: "#c2410c" },
  { code: "airport", label: "Airports", color: "#0369a1" },
] as const;
const HIGHWAY_COLOR = "#2a3448"; // --navy-2
const PLANNED: maplibregl.ExpressionSpecification = ["in", ["get", "status"], ["literal", ["under_construction", "proposed"]]];
const STATUS_SUFFIX: maplibregl.ExpressionSpecification = ["match", ["get", "status"], "under_construction", " (u/c)", "proposed", " (proposed)", ""];

type LayerKey = "districts" | "talukas" | "highway" | (typeof INFRA_POINTS)[number]["code"];
const EMPTY_FC: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

export type MapMode = "2d" | "3d";

const PIN_RING: Record<string, string> = { ongoing: "#12706f", ongoing_extended: "#b5651d", completed: "#2d5e9e" };
const NAVY = "#1b2333"; // --navy
const CLUSTER_MAX_ZOOM = 14;
/** Max entries listed in one stacked-projects popup. */
const STACK_LIST_MAX = 100;

/**
 * Badge registry: one entry per canonical developer key (`bk` from mapPoints), with a stable numeric index
 * used in image ids (`badge|<idx>|<status>` for pins, `cbadge|<idx>` for clusters). Indices only grow, so an
 * image drawn for an index never changes meaning when the data is filtered.
 */
/** Parses the `map=zoom/lat/lng[/bearing[/pitch]]` hash parameter (MapLibre's format, so old shared links work). */
export function parseMapHash(hash: string): { zoom: number; lat: number; lng: number; bearing: number; pitch: number } | null {
  const part = hash.replace(/^#/, "").split("&").find((p) => p.startsWith("map="));
  if (!part) return null;
  const [zoom, lat, lng, bearing = 0, pitch = 0] = part.slice(4).split("/").map(Number);
  if (![zoom, lat, lng, bearing, pitch].every(Number.isFinite)) return null;
  return { zoom, lat, lng, bearing, pitch };
}

/** The hash with its `map=` parameter set to this view (other parameters kept); precision as MapLibre's. */
export function withMapHash(hash: string, zoom: number, center: { lng: number; lat: number }, bearing: number, pitch: number): string {
  const precision = Math.max(0, Math.ceil((zoom * Math.LN2 + Math.log(512 / 360 / 0.5)) / Math.LN10));
  const m = Math.pow(10, precision);
  const round = (v: number) => Math.round(v * m) / m;
  let value = `${Math.round(zoom * 100) / 100}/${round(center.lat)}/${round(center.lng)}`;
  if (bearing || pitch) value += `/${Math.round(bearing * 10) / 10}`;
  if (pitch) value += `/${Math.round(pitch)}`;
  const others = hash.replace(/^#/, "").split("&").filter((p) => p && !p.startsWith("map="));
  return "#" + [`map=${value}`, ...others].join("&");
}

type BadgeMeta = { ini: string; logo: string | null };
type LogoState = ImageBitmap | HTMLImageElement | "loading" | "error";
class BadgeRegistry {
  index = new Map<string, number>();
  meta: BadgeMeta[] = [];
  logos = new Map<string, LogoState>();
  /** Logos that are white / very light on transparency (made for dark headers): drawn on a navy disc. */
  lightLogos = new Set<string>();
  /** Image ids drawn per badge index (redrawn when its logo arrives). */
  ids = new Map<number, Set<string>>();
  idx(key: string, meta: BadgeMeta): number {
    let i = this.index.get(key);
    if (i == null) {
      i = this.meta.length;
      this.index.set(key, i);
      this.meta.push(meta);
    } else if (meta.logo && !this.meta[i].logo) {
      this.meta[i] = meta;
    }
    return i;
  }
}

function logoUsable(url: string | null): url is string {
  return isSelfServed(url, typeof window !== "undefined" ? [window.location.origin] : []);
}

/**
 * True when a logo's visible pixels are almost all white / very light (6 of the 19 approved logos on 2026-11-25:
 * white-on-transparent marks made for dark website headers). On the badge's white disc they were invisible and the
 * pin looked like an empty circle. Samples a 24×24 copy; false when the image cannot be read.
 */
function isLightLogo(img: ImageBitmap | HTMLImageElement): boolean {
  try {
    const c = document.createElement("canvas");
    c.width = c.height = 24;
    const g = c.getContext("2d", { willReadFrequently: true });
    if (!g) return false;
    const w = img.width, h = img.height;
    if (!(w > 0 && h > 0)) return false;
    const s = Math.min(24 / w, 24 / h);
    g.drawImage(img, (24 - w * s) / 2, (24 - h * s) / 2, w * s, h * s);
    const d = g.getImageData(0, 0, 24, 24).data;
    let opaque = 0, dark = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 128) continue;
      opaque++;
      if ((0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255 < 0.8) dark++;
    }
    return opaque > 0 && dark / opaque < 0.08;
  } catch {
    return false;
  }
}

/** Draws a logo (contain-fit) or initials inside a white disc of radius `r` centred at (cx, cy); a light logo gets a navy disc. */
function drawDiscContent(g: CanvasRenderingContext2D, cx: number, cy: number, r: number, meta: BadgeMeta | undefined, logo: LogoState | undefined, px: number, light = false) {
  if (logo && typeof logo !== "string") {
    const w = "width" in logo ? logo.width : 0, h = "height" in logo ? logo.height : 0;
    if (w > 0 && h > 0) {
      const box = r * 1.42; // square inscribed in the disc
      const s = Math.min(box / w, box / h);
      g.save();
      g.beginPath();
      g.arc(cx, cy, r, 0, Math.PI * 2);
      g.clip();
      if (light) {
        g.fillStyle = NAVY;
        g.fillRect(cx - r, cy - r, r * 2, r * 2);
      }
      g.drawImage(logo, cx - (w * s) / 2, cy - (h * s) / 2, w * s, h * s);
      g.restore();
      return;
    }
  }
  const ini = meta?.ini ?? "";
  g.fillStyle = NAVY;
  g.font = `700 ${ini.length > 1 ? 13 * px : 15 * px}px Inter, system-ui, sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(ini || "•", cx, cy + px);
}

function disc(g: CanvasRenderingContext2D, cx: number, cy: number, r: number, ring: string, px: number, shadow = true) {
  g.beginPath();
  g.arc(cx, cy, r, 0, Math.PI * 2);
  g.fillStyle = "#ffffff";
  if (shadow) {
    g.shadowColor = "rgba(15,30,61,0.28)";
    g.shadowBlur = 4 * px;
    g.shadowOffsetY = 1 * px;
  }
  g.fill();
  g.shadowColor = "transparent";
  g.shadowBlur = 0;
  g.shadowOffsetY = 0;
  g.lineWidth = 3 * px;
  g.strokeStyle = ring;
  g.stroke();
}

/**
 * One reusable 2D context per badge size, created with `willReadFrequently` (perf 2026-11-24). Every badge is read
 * back with getImageData for MapLibre; on a fresh GPU-accelerated canvas each readback stalls the main thread
 * (~11 ms per badge in the lab, ~0.45 s for the 40 badges of the opening view). A CPU-backed canvas reads back
 * without a GPU round-trip, and reusing it avoids allocating a canvas per badge.
 */
const badgeContexts = new Map<number, CanvasRenderingContext2D | null>();
function badgeContext(size: number): CanvasRenderingContext2D | null {
  let g = badgeContexts.get(size);
  if (g === undefined) {
    const c = document.createElement("canvas");
    c.width = c.height = size;
    g = c.getContext("2d", { willReadFrequently: true });
    badgeContexts.set(size, g);
  }
  if (!g) return null;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, size, size);
  return g;
}

/**
 * Renders a badge image: `badge|<idx>|<status>` (round pin, status ring) or `cbadge|<idx>` (cluster: the same
 * badge over two offset discs, so a cluster reads as overlapping pins). Returns RGBA data or null.
 */
function renderBadge(id: string, reg: BadgeRegistry): { width: number; height: number; data: Uint8Array } | null {
  const [kind, idxStr = "", status = ""] = id.split("|");
  const idx = Number(idxStr);
  const meta = reg.meta[idx];
  const logo = meta?.logo ? reg.logos.get(meta.logo) : undefined;
  const light = !!meta?.logo && reg.lightLogos.has(meta.logo);
  const px = 2;
  const cluster = kind === "cbadge";
  const size = (cluster ? 52 : 40) * px;
  const g = badgeContext(size);
  if (!g) return null;
  if (cluster) {
    const r = 17 * px;
    disc(g, r + 2 * px, r + 2 * px, r * 0.9, "#a49d8f", px); // back pin (top-left), peeking out behind
    const cx = size - r - 3 * px, cy = size - r - 3 * px; // front pin: centre is (+6, +6) css px from the icon centre
    disc(g, cx, cy, r, NAVY, px);
    drawDiscContent(g, cx, cy, r - 3 * px, meta, logo, px, light);
  } else {
    const r = size / 2;
    disc(g, r, r, r - 2 * px, PIN_RING[status] ?? "#857f72", px);
    drawDiscContent(g, r, r, r - 5 * px, meta, logo, px, light);
  }
  try {
    const data = g.getImageData(0, 0, size, size);
    return { width: size, height: size, data: new Uint8Array(data.data.buffer) };
  } catch {
    // Tainted canvas (logo not CORS-readable): redraw with initials only. A tainted canvas stays tainted even when
    // cleared, so the shared one is dropped and a clean one is created for the retry.
    badgeContexts.delete(size);
    if (logo && meta?.logo) {
      reg.logos.set(meta.logo, "error");
      return renderBadge(id, reg);
    }
    return null;
  }
}

/** styleimagemissing handler: draw now (initials), then swap in the developer's approved logo when it loads. */
function provideBadge(map: maplibregl.Map, id: string, reg: BadgeRegistry) {
  const img = renderBadge(id, reg);
  if (!img) return;
  if (!map.hasImage(id)) map.addImage(id, img, { pixelRatio: 2 });
  const idx = Number(id.split("|")[1]);
  if (!reg.ids.has(idx)) reg.ids.set(idx, new Set());
  reg.ids.get(idx)!.add(id);
  const url = reg.meta[idx]?.logo ?? null;
  if (!logoUsable(url) || reg.logos.has(url)) return;
  reg.logos.set(url, "loading");
  map
    .loadImage(optimizedSrc(url, 96))
    .then(({ data }) => {
      reg.logos.set(url, data);
      if (isLightLogo(data)) {
        reg.lightLogos.add(url);
        LIGHT_LOGOS.add(url);
      }
      // Redraw every badge image that uses this logo (any developer key sharing the file).
      reg.meta.forEach((m, i) => {
        if (m.logo !== url) return;
        for (const imgId of reg.ids.get(i) ?? []) {
          if (!map.hasImage(imgId)) continue;
          const next = renderBadge(imgId, reg);
          if (next) map.updateImage(imgId, next);
        }
      });
    })
    .catch(() => reg.logos.set(url, "error"));
}
export type MapHandle = {
  flyTo: (lng: number, lat: number, zoom?: number) => void;
  resize: () => void;
  /** Opens the (pinned) preview card of a project shown on the map; false when it is not on the map. */
  openCard: (id: number) => boolean;
};

/**
 * Canvas pixel ratio, clamped to 2 (perf, spec §10): a 3x phone or a zoomed-in browser would otherwise render up to
 * 2.25x the pixels of a 2x canvas for no visible gain.
 */
const MAX_PIXEL_RATIO = 2;
function clampedPixelRatio(): number {
  const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
  return Math.min(dpr, MAX_PIXEL_RATIO);
}

/** Camera moves are instant when the user asks for reduced motion. */
function reducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
const animMs = (ms: number) => (reducedMotion() ? 0 : ms);

function firstSymbolLayerId(map: maplibregl.Map): string | undefined {
  return map.getStyle().layers.find((l) => l.type === "symbol")?.id;
}

function enable3d(map: maplibregl.Map) {
  if (!map.getSource("vp-terrain")) map.addSource("vp-terrain", TERRAIN_SOURCE);
  if (!map.getSource("vp-hillshade-src")) map.addSource("vp-hillshade-src", { ...TERRAIN_SOURCE, attribution: undefined });
  if (!map.getLayer("vp-hillshade")) {
    map.addLayer(
      { id: "vp-hillshade", type: "hillshade", source: "vp-hillshade-src", paint: { "hillshade-exaggeration": 0.25, "hillshade-shadow-color": "#9aa5b8" } },
      firstSymbolLayerId(map),
    );
  }
  map.setTerrain({ source: "vp-terrain", exaggeration: 1.4 });
  if (!map.getLayer(BUILDINGS_3D.id)) map.addLayer(BUILDINGS_3D, firstSymbolLayerId(map));
  if (map.getLayer("building")) map.setLayoutProperty("building", "visibility", "none");
  map.setSky({ "sky-color": "#dfe8f3", "horizon-color": "#ece6da", "sky-horizon-blend": 0.5, "horizon-fog-blend": 0.5, "fog-color": "#ece6da", "fog-ground-blend": 0.12 });
  map.easeTo({ pitch: 60, bearing: -20, duration: animMs(900) });
}

function disable3d(map: maplibregl.Map) {
  map.setTerrain(null);
  if (map.getLayer(BUILDINGS_3D.id)) map.removeLayer(BUILDINGS_3D.id);
  if (map.getLayer("vp-hillshade")) map.removeLayer("vp-hillshade");
  if (map.getLayer("building")) map.setLayoutProperty("building", "visibility", "visible");
  map.easeTo({ pitch: 0, bearing: 0, duration: animMs(700) });
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const STATUS_TEXT: Record<string, string> = { ongoing: "Ongoing", ongoing_extended: "Ongoing (extended)", completed: "Completed", lapsed: "Lapsed", deregistered: "Deregistered", abeyance: "Abeyance" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthYear = (ym: string | null) => (ym && /^\d{4}-\d{2}/.test(ym) ? `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}` : "Unavailable");

const TYPE_TEXT: Record<string, string> = { residential: "Residential", commercial: "Commercial", mixed: "Mixed use", plotted: "Plotted", others: "Other" };
function inr(n: number): string {
  if (n >= 1e7) return `₹${(n / 1e7).toFixed(2).replace(/\.?0+$/, "")} Cr`;
  if (n >= 1e5) return `₹${(n / 1e5).toFixed(2).replace(/\.?0+$/, "")} L`;
  return `₹${Math.round(n).toLocaleString("en-IN")}`;
}

type PointProps = MapFeatureCollection["features"][number]["properties"] & { slim?: 1 };

/**
 * Anchor of a hover card: beside the pin on the wider side, and below / centred / above it depending on the pin's
 * height in the map, so the ~400 px card fits without panning.
 */
function hoverAnchor(map: maplibregl.Map, at: LngLat): maplibregl.PositionAnchor {
  const pt = map.project(at);
  const { clientWidth: w, clientHeight: h } = map.getContainer();
  const side = pt.x < w / 2 ? "left" : "right";
  if (pt.y < h * 0.34) return `top-${side}`;
  if (pt.y > h * 0.66) return `bottom-${side}`;
  return side;
}

/** Slim pins (main map) carry no card details: those are loaded from /api/projects/map/cards when needed. */
const isSlim = (p: PointProps) => Number(p.slim) === 1;

/** Shown while a slim pin's card details load: name, developer and the project link right away. */
function loadingHtml(p: PointProps, newTab: boolean): string {
  const href = `/projects/${encodeURIComponent(p.slug)}`;
  const t = newTab ? ' target="_blank" rel="noopener"' : "";
  return `<div class="vp-card"><div class="vp-card-body">
    <a href="${href}" class="vp-card-title"${t}>${esc(p.name)}</a>
    <div class="vp-card-dev">${esc(p.developer ?? "Developer unavailable")}</div>
    <div class="vp-card-meta" role="status">Loading details…</div>
    <div class="vp-card-actions"><a href="${href}" class="vp-card-btn vp-card-btn-primary"${t}>View project</a><a href="${href}#enquire" class="vp-card-btn"${t}>Enquire</a></div>
  </div></div>`;
}

/** Feature properties as they come back from MapLibre (values may be missing/stringified on old payloads). */
function propsOf(raw: unknown): PointProps {
  return raw as PointProps;
}

/**
 * "From ₹X", or "₹X – ₹Y" when a maximum is known, only when a minimum price exists AND it has a source
 * (confidence not "unavailable"); otherwise "Price on request".
 */
function priceText(priceMin: number | null | undefined, priceConf: string | null | undefined, priceMax?: number | null): string {
  const n = Number(priceMin);
  if (!(Number.isFinite(n) && n > 0 && priceConf && priceConf !== "unavailable")) return "Price on request";
  const m = Number(priceMax);
  return priceMax != null && Number.isFinite(m) && m > n ? `${inr(n)} – ${inr(m)}` : `From ${inr(n)}`;
}

/** Light logos seen by any map on this page (filled as pin badges load): pop-up cards give them a navy disc too. */
const LIGHT_LOGOS = new Set<string>();

function monogramHtml(p: PointProps, cls: string): string {
  const ini = esc(p.ini || developerInitials(p.developer, p.name));
  const logo = logoUsable(p.logo ?? null) ? p.logo : null;
  return logo
    ? `<span class="${cls}${LIGHT_LOGOS.has(logo) ? " is-light" : ""}"><img src="${esc(optimizedSrc(logo, 96))}" alt="" width="40" height="40" loading="lazy" decoding="async" /></span>`
    : `<span class="${cls}">${ini}</span>`;
}

function heroHtml(p: PointProps): string {
  const img = logoUsable(p.img ?? null) ? p.img : null;
  if (!img) return `<div class="vp-card-hero" aria-hidden="true">${monogramHtml(p, "vp-card-mono")}</div>`;
  const w = Number(p.imgW) > 0 ? Number(p.imgW) : 600;
  const h = Number(p.imgH) > 0 ? Number(p.imgH) : 300;
  const credit = p.imgCredit ? `<span class="vp-card-credit">Image: ${esc(p.imgCredit)}</span>` : "";
  return `<div class="vp-card-hero vp-card-hero-img"><img src="${esc(optimizedSrc(img, 640))}" alt="${esc(p.name)}, project image" width="${w}" height="${h}" loading="lazy" decoding="async" />${credit}</div>`;
}

/** Set by editor maps (admin pin tool): popup links open in a new tab so the editor never navigates away. */
let popupLinkTarget = "";
function popupHtml(p: PointProps, lng: number, lat: number, backCount = 0, newTab = false): string {
  popupLinkTarget = newTab ? ' target="_blank" rel="noopener"' : "";
  const x = p;
  const href = `/projects/${encodeURIComponent(p.slug)}`;
  const priceStr = priceText(x.priceMin, x.priceConf, x.priceMax);
  const price = esc(priceStr);
  // Where the price comes from, as plain escaped text (e.g. "Housiey, checked 17 Nov 2026").
  const priceSrc = priceStr !== "Price on request" && x.priceLabel ? `<div class="vp-card-price-src">${esc(x.priceLabel)}</div>` : "";
  const chips = [x.ptype ? TYPE_TEXT[x.ptype] ?? x.ptype : null, STATUS_TEXT[p.status] ?? p.status].filter(Boolean)
    .map((c) => `<span class="vp-card-chip">${esc(c)}</span>`).join("");
  const ext = streetLevelLinks(lat, lng).slice(0, 2)
    .map((l) => `<a href="${esc(l.href)}" target="_blank" rel="noopener noreferrer">${esc(l.label)}</a>`).join(" · ");
  const approx = approximateLabel(x.acc);
  const back = backCount > 1
    ? `<button type="button" class="vp-stack-back" data-stack-back>&larr; All ${backCount} projects here</button>`
    : "";
  return `<div class="vp-card">
    ${back}
    ${heroHtml(p)}
    <div class="vp-card-body">
      <a href="${href}" class="vp-card-title"${popupLinkTarget}>${esc(p.name)}</a>
      <div class="vp-card-dev">${esc(p.developer ?? "Developer unavailable")}</div>
      <div class="vp-card-price">${price}</div>${priceSrc}
      <div class="vp-card-meta">${p.units ? `${esc(Number(p.units).toLocaleString("en-IN"))} units · ` : ""}Completion ${esc(monthYear(p.completion))}</div>
      <div class="vp-card-addr" title="${esc(x.addr ?? x.area ?? "")}">${esc(x.addr ?? x.area ?? "Address unavailable")}</div>
      <div class="vp-card-meta">${chips}</div>
      ${approx ? `<div class="vp-card-approx">${esc(approx)}</div>` : ""}
      <div class="vp-card-loc">${p.loc === "verified" ? "Location verified" : "Location indicative (open data)"}</div>
      <div class="vp-card-actions">
        <a href="${href}" class="vp-card-btn vp-card-btn-primary"${popupLinkTarget}>View project</a>
        <a href="${href}#enquire" class="vp-card-btn"${popupLinkTarget}>Enquire</a>
      </div>
      <div class="vp-card-ext">Street-level: ${ext}</div>
    </div>
  </div>`;
}

/** One popup listing every project stacked on one spot; each entry opens its full card. */
function stackHtml(list: PointProps[], total: number): string {
  const rows = list.map((p) => {
    const href = `/projects/${encodeURIComponent(p.slug)}`;
    const ring = PIN_RING[p.status] ?? "#857f72";
    return `<li class="vp-stack-row">
      <button type="button" class="vp-stack-item" data-stack-id="${esc(p.id)}">
        <span class="vp-stack-badge-wrap" style="border-color:${ring}">${monogramHtml(p, "vp-stack-badge")}</span>
        <span class="vp-stack-text">
          <span class="vp-stack-name">${esc(p.name)}</span>
          <span class="vp-stack-dev">${esc(p.developer ?? "Developer unavailable")}</span>
          <span class="vp-card-chip">${esc(STATUS_TEXT[p.status] ?? p.status)}</span>
        </span>
      </button>
      <a href="${href}" class="vp-stack-link" aria-label="View project: ${esc(p.name)}">View project</a>
    </li>`;
  }).join("");
  const more = total > list.length ? `<p class="vp-stack-more">Showing ${list.length} of ${total}. Search by name or use the project list to find the rest.</p>` : "";
  return `<div class="vp-card vp-stack">
    <p class="vp-stack-head" id="vp-stack-head">${total} projects at this location</p>
    <ul class="vp-stack-list" aria-labelledby="vp-stack-head">${rows}</ul>
    ${more}
    <p class="vp-stack-note">${list.every((p) => p.loc === "verified") ? "Location verified" : "Location indicative (open data)"}: these projects share one map position. Where the exact site is not known, the pin marks the middle of the PIN code or locality.</p>
  </div>`;
}

export type PinBadge = { ini: string; logo: string | null };
export type MarkerSpec = {
  lng: number;
  lat: number;
  zoom?: number;
  /** Developer badge drawn inside the pin (logo, else initials). */
  badge?: PinBadge | null;
  /** Accessible name, e.g. "Dotom Isle-Shakti location". */
  label?: string;
  /** An unsaved pin (admin pin tool): dashed outline. */
  draft?: boolean;
};

/** The highlighted project's pin: a map-pin shape with the developer's logo (initials fallback). */
function pinElement(m: MarkerSpec, draggable: boolean): HTMLElement {
  const el = document.createElement("div");
  el.className = "vp-pin";
  el.dataset.vpPin = "";
  updatePinElement(el, m, draggable);
  return el;
}
function updatePinElement(el: HTMLElement, m: MarkerSpec, draggable: boolean) {
  const logo = logoUsable(m.badge?.logo ?? null) ? m.badge!.logo! : null;
  const ini = esc(m.badge?.ini || "");
  const sig = `${logo}|${ini}|${m.draft ? 1 : 0}|${draggable ? 1 : 0}|${m.label ?? ""}`;
  if (el.dataset.sig === sig) return;
  el.dataset.sig = sig;
  el.dataset.draft = m.draft ? "true" : "false";
  el.dataset.draggable = draggable ? "true" : "false";
  el.setAttribute("role", "img");
  el.setAttribute("aria-label", m.label ?? "Project location");
  el.innerHTML = `<svg viewBox="0 0 44 56" aria-hidden="true" focusable="false"><path class="vp-pin-body" d="M22 54.5C22 54.5 2.5 33.5 2.5 22a19.5 19.5 0 1 1 39 0C41.5 33.5 22 54.5 22 54.5Z"/></svg>`
    + `<span class="vp-pin-disc" aria-hidden="true">${logo ? `<img src="${esc(optimizedSrc(logo, 96))}" alt="" width="34" height="34" decoding="async" />` : ini || "&bull;"}</span>`;
}

/** Neighbour pins: projects around the highlighted one, loaded for the visible area only. */
export type NeighbourSpec = { excludeId?: number | null; minZoom?: number };

type Props = {
  points?: MapFeatureCollection | MapPinCollection | null;
  /**
   * Called (debounced) after the map stops moving with the visible bounds [w, s, e, n]. `user` is true when the
   * person moved the map (drag, wheel, keys, zoom buttons, cluster click), false for the first view and code moves.
   */
  onViewChange?: (bounds: Bbox, user: boolean) => void;
  selectedId?: number | null;
  highlightId?: number | null;
  onSelect?: (id: number | null) => void;
  showLayerControls?: boolean;
  /** Status legend (defaults to on for the explore map, off in single-marker mode). */
  showLegend?: boolean;
  /** Position classes for the legend (lets the page keep it clear of its own overlays). */
  legendClassName?: string;
  className?: string;
  /** Single-marker mode (project pages, admin review): the highlighted pin. */
  marker?: MarkerSpec | null;
  /** The pin can be dragged (admin pin tool). */
  draggableMarker?: boolean;
  onMarkerDrag?: (lng: number, lat: number) => void;
  /** Show the other projects in view as faded, clickable pins (bbox-limited loads from /api/projects/map). */
  neighbours?: NeighbourSpec | null;
  onMapClick?: (lng: number, lat: number) => void;
  useHash?: boolean;
  /** Accessible name of the map region. */
  label?: string;
};

export const MapView = forwardRef<MapHandle, Props>(function MapView(
  {
    points, selectedId, highlightId, onSelect, showLayerControls = true, showLegend, legendClassName = "bottom-10 left-3", className = "", marker,
    draggableMarker = false, onMarkerDrag, neighbours, onMapClick, useHash = true, label = "Map of the Mumbai Metropolitan Region", onViewChange,
  },
  ref,
) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const layersRef = useRef<HTMLDetailsElement>(null);
  const initialHash = useRef<string | null>(null);
  const onSelectRef = useRef(onSelect);
  const onMapClickRef = useRef(onMapClick);
  const onMarkerDragRef = useRef(onMarkerDrag);
  const onViewChangeRef = useRef(onViewChange);
  /** Full card properties by project id (from full payloads and /api/projects/map/cards). */
  const cardCache = useRef(new Map<number, PointProps>());
  /** The features currently drawn (for openCard). */
  const shownRef = useRef<Array<{ at: LngLat; props: PointProps }>>([]);
  /** Opens a project's card (set once the map has loaded). */
  const openCardRef = useRef<((id: number) => boolean) | null>(null);
  /** Mobile bottom card ("sheet"): its container, content root and open state. */
  const sheetRef = useRef<HTMLDivElement>(null);
  const sheetBodyRef = useRef<HTMLDivElement>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const closeCardRef = useRef<(() => void) | null>(null);
  const swipeRef = useRef<{ y: number; t: number } | null>(null);
  const faded = !!neighbours;
  const [nbPoints, setNbPoints] = useState<MapFeatureCollection | null>(null);
  const [viewsOpen, setViewsOpen] = useState(false);
  const viewsBtnRef = useRef<HTMLButtonElement>(null);
  const viewsPanelRef = useRef<HTMLDivElement>(null);
  const viewsId = useId();
  const [ready, setReady] = useState(false);
  const [mode, setMode] = useState<MapMode>("2d");
  const modeRef = useRef<MapMode>("2d");
  const [basemap, setBasemap] = useState<BasemapId>("classic");
  const basemapRef = useRef<BasemapId>("classic");
  const [styleGen, setStyleGen] = useState(0); // bumps after every (re)loaded style so overlays/data are re-applied
  const [relief, setRelief] = useState(false);
  const lastStyleGen = useRef(0);
  const [layers, setLayers] = useState<Record<LayerKey, boolean>>({
    districts: true, talukas: false, highway: false, metro_station: false, rail_station: false, airport: false,
  });
  const [highwayState, setHighwayState] = useState<"idle" | "loading" | "empty" | "ok" | "error">("idle");
  const [legendOpen, setLegendOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Re-requests tiles that failed to download (set by the map effect; also behind the banner's Retry button). */
  const retryTilesRef = useRef<(() => void) | null>(null);
  const loadedInfra = useRef(new Set<string>());
  const legendId = useId();
  const legendOn = showLegend ?? (showLayerControls && !marker);
  const badgesRef = useRef(new BadgeRegistry());
  /** Signature of the data last passed to setData on vp-projects; reset whenever that source is (re)created. */
  const lastDataKey = useRef<string | null>(null);

  onSelectRef.current = onSelect;
  onViewChangeRef.current = onViewChange;
  onMapClickRef.current = onMapClick;
  onMarkerDragRef.current = onMarkerDrag;

  useImperativeHandle(ref, () => ({
    flyTo: (lng, lat, zoom = 15) => mapRef.current?.flyTo({ center: [lng, lat], zoom, ...(reducedMotion() ? { duration: 0 } : {}) }),
    resize: () => mapRef.current?.resize(),
    openCard: (id) => openCardRef.current?.(id) ?? false,
  }));

  useEffect(() => {
    if (!container.current) return;
    if (useHash) {
      if (initialHash.current === null) initialHash.current = window.location.hash;
      if (/[#&]map=/.test(initialHash.current) && !/[#&]map=/.test(window.location.hash)) {
        window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search + initialHash.current);
      }
    }
    const hashView = useHash ? parseMapHash(window.location.hash) : null;
    // The page that owns this map: the URL hash is only ever written while it is still the current page.
    const ownPath = window.location.pathname;
    const initialBasemap: BasemapId = storedBasemap();
    basemapRef.current = initialBasemap;
    setBasemap(initialBasemap);
    const map = new maplibregl.Map({
      container: container.current,
      style: (BASEMAPS.find((b) => b.id === initialBasemap) ?? BASEMAPS[0]).style(),
      ...(marker
        ? { center: [marker.lng, marker.lat] as [number, number], zoom: marker.zoom ?? 15 }
        : hashView
          ? { center: [hashView.lng, hashView.lat] as [number, number], zoom: hashView.zoom, bearing: hashView.bearing, pitch: hashView.pitch }
          : { bounds: DEFAULT_BOUNDS, fitBoundsOptions: { padding: 16 } }),
      maxBounds: [
        [71.8, 17.8],
        [74.4, 21.0],
      ],
      maxPitch: 75,
      pixelRatio: clampedPixelRatio(),
      // Our own #map= hash (below), not MapLibre's: MapLibre's writes to whatever page is current, so a menu click
      // while the map was still settling left "/projects#map=…" behind (2026-11-25).
      hash: false,
      attributionControl: { compact: true },
    });
    mapRef.current = map;
    let hashTimer: ReturnType<typeof setTimeout> | null = null;
    const writeHash = () => {
      hashTimer = null;
      if (!useHash || mapRef.current !== map || window.location.pathname !== ownPath) return;
      const next = withMapHash(window.location.hash, map.getZoom(), map.getCenter(), map.getBearing(), map.getPitch());
      if (next !== window.location.hash) window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search + next);
    };
    if (useHash) {
      map.on("moveend", () => {
        if (!hashTimer) hashTimer = setTimeout(writeHash, 300);
      });
    }
    // Re-clamp the pixel ratio when the display resolution changes (browser zoom, moving to another monitor). The
    // media query matches the current DPR only, so it is re-armed after every change.
    let dprQuery: MediaQueryList | null = null;
    const onDprChange = () => {
      dprQuery?.removeEventListener("change", onDprChange);
      dprQuery = typeof window.matchMedia === "function" ? window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`) : null;
      dprQuery?.addEventListener("change", onDprChange);
      const next = clampedPixelRatio();
      if (mapRef.current === map && map.getPixelRatio() !== next) map.setPixelRatio(next);
    };
    onDprChange();
    // Single-marker maps (project page, admin review) are short: the zoom control goes top-left so the 2D/3D toggle
    // (top-right) and the compact attribution (bottom-right) never overlap it (axe target-size).
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), marker ? "top-left" : "bottom-right");
    if (!marker) map.addControl(new maplibregl.GeolocateControl({ trackUserLocation: false }), "bottom-right");
    map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");
    // Network failures (root-cause analysis 2026-11-25). The tile hosts, CSP, CORS and our proxy were all verified
    // healthy; "Failed to fetch" only arises when the visitor's own connection drops a request (Wi-Fi blip, sleep/
    // resume, ISP/QUIC reset). The defect was ours: MapLibre 6.18 never re-requests an errored tile, so one dropped
    // request left a permanently blank patch (or a blank map, if the first tiles failed) plus a permanent banner.
    //  - Detection uses AJAXError status 0 (network-level, every browser) with the Chrome / Firefox / Safari texts
    //    as fallback; HTTP errors (404 etc.) carry a status and are not connection problems.
    //  - Tiles are retried by id: a whole-source refreshTiles(id) leaves errored tiles stuck ("loading" with an
    //    actor → no request), whereas refreshTiles(id, tileIds) reloads them as "expired". GeoJSON sources loaded
    //    from a URL (district / taluka boundaries) are retried by setData(url).
    //  - Retries never give up while something is outstanding: 4 s doubling to 15 s, and immediately when the
    //    browser comes back online, the tab becomes visible / focused again, or the user moves the map.
    //  - The banner clears when a retried tile or source loads and nothing else is outstanding.
    type TileXYZ = { x: number; y: number; z: number };
    const failed = new Map<string, Map<string, TileXYZ>>();
    const failedData = new Set<string>();
    let retryDelay = 4000;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const pending = () => failed.size > 0 || failedData.size > 0;
    const isNetworkError = (err: (Error & { status?: number }) | undefined) =>
      !!err && (err.status === 0 || /failed to fetch|networkerror|load failed|network error/i.test(err.message ?? ""));
    const scheduleRetry = () => {
      if (retryTimer || !pending()) return;
      retryTimer = setTimeout(() => retryTiles(), retryDelay);
      retryDelay = Math.min(retryDelay * 2, 15_000);
    };
    const retryTiles = () => {
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      const batch = [...failed.entries()];
      const data = [...failedData];
      failed.clear();
      failedData.clear();
      for (const [id, tiles] of batch) if (map.getSource(id) && tiles.size) map.refreshTiles(id, [...tiles.values()]);
      for (const id of data) {
        const src = map.getSource(id) as maplibregl.GeoJSONSource | undefined;
        const url = src?.type === "geojson" ? src.serialize().data : undefined;
        if (src && typeof url === "string") src.setData(url);
      }
    };
    retryTilesRef.current = () => {
      retryDelay = 4000;
      retryTiles();
    };
    const retryNowIfPending = () => {
      if (pending() && document.visibilityState === "visible") retryTiles();
    };
    map.on("error", (e: maplibregl.ErrorEvent & { sourceId?: string; tile?: { tileID?: { canonical?: TileXYZ } } }) => {
      if (!isNetworkError(e.error as Error & { status?: number })) return;
      const c = e.tile?.tileID?.canonical;
      if (e.sourceId && c) {
        const tiles = failed.get(e.sourceId) ?? new Map<string, TileXYZ>();
        tiles.set(`${c.z}/${c.x}/${c.y}`, { x: c.x, y: c.y, z: c.z });
        failed.set(e.sourceId, tiles);
      } else if (e.sourceId) {
        failedData.add(e.sourceId);
      }
      setError("Some map tiles could not be loaded. Check your connection.");
      scheduleRetry();
    });
    map.on("data", (e) => {
      // Something arrived: the connection works again. Clear once nothing is waiting for a retry.
      if (e.dataType !== "source" || pending() || retryTimer) return;
      if (("tile" in e && e.tile) || ("sourceDataType" in e && e.sourceDataType === "metadata")) {
        retryDelay = 4000;
        setError(null);
      }
    });
    map.on("moveend", retryNowIfPending);
    const onOnline = () => retryTilesRef.current?.();
    window.addEventListener("online", onOnline);
    window.addEventListener("focus", retryNowIfPending);
    document.addEventListener("visibilitychange", retryNowIfPending);
    map.on("click", (e) => {
      if (!onMapClickRef.current) return;
      // A click on a (faded) project pin opens its popup only; it never moves the edited pin.
      const layers = ["vp-points", "vp-clusters"].filter((id) => map.getLayer(id));
      if (layers.length && map.queryRenderedFeatures(e.point, { layers }).length) return;
      onMapClickRef.current(e.lngLat.lng, e.lngLat.lat);
    });

    // Our overlays live inside the style, so they are (re)added after every style load (incl. basemap switches).
    const addOverlays = () => {
      if (map.getSource("vp-projects")) return;
      // Boundaries (OSM, ODbL) - loaded lazily from our API.
      map.addSource("vp-districts", { type: "geojson", data: "/api/geo/boundaries?level=district", attribution: "Boundaries © OpenStreetMap contributors" });
      map.addSource("vp-talukas", { type: "geojson", data: "/api/geo/boundaries?level=taluka" });
      map.addLayer({ id: "vp-district-line", type: "line", source: "vp-districts", paint: { "line-color": "#1b2333", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 1, 13, 2.5], "line-opacity": 0.45, "line-dasharray": [3, 2] } });
      map.addLayer({ id: "vp-taluka-line", type: "line", source: "vp-talukas", layout: { visibility: "none" }, paint: { "line-color": "#4a5263", "line-width": 1, "line-opacity": 0.5, "line-dasharray": [1, 2] } });

      // Highways (lines) - loaded on first toggle; drawn under stations and project pins.
      map.addSource("vp-infra-highway", { type: "geojson", data: EMPTY_FC });
      const lineLayout: maplibregl.LineLayerSpecification["layout"] = { visibility: "none", "line-join": "round", "line-cap": "round" };
      map.addLayer({ id: "vp-infra-highway-casing", type: "line", source: "vp-infra-highway", layout: lineLayout, paint: {
        "line-color": "#ffffff", "line-width": ["interpolate", ["linear"], ["zoom"], 9, 3, 14, 8],
      } });
      map.addLayer({ id: "vp-infra-highway", type: "line", source: "vp-infra-highway", filter: ["!", PLANNED], layout: lineLayout, paint: {
        "line-color": HIGHWAY_COLOR, "line-width": ["interpolate", ["linear"], ["zoom"], 9, 1.5, 14, 4.5], "line-opacity": 0.85,
      } });
      map.addLayer({ id: "vp-infra-highway-planned", type: "line", source: "vp-infra-highway", filter: PLANNED, layout: { visibility: "none", "line-join": "round" }, paint: {
        "line-color": HIGHWAY_COLOR, "line-width": ["interpolate", ["linear"], ["zoom"], 9, 1.5, 14, 4], "line-opacity": 0.6, "line-dasharray": [2, 1.5],
      } });
      map.addLayer({ id: "vp-infra-highway-label", type: "symbol", source: "vp-infra-highway", minzoom: 10, layout: {
        visibility: "none", "symbol-placement": "line", "text-field": ["concat", ["coalesce", ["get", "name"], ["get", "ref"], ""], STATUS_SUFFIX],
        "text-size": 11, "text-font": ["Noto Sans Regular"], "text-max-angle": 30,
      }, paint: { "text-color": HIGHWAY_COLOR, "text-halo-color": "#ffffff", "text-halo-width": 1.5 } });

      // Infrastructure points (Wikidata, CC0) - loaded on first toggle.
      for (const { code, color } of INFRA_POINTS) {
        map.addSource(`vp-infra-${code}`, { type: "geojson", data: EMPTY_FC, attribution: "Stations: Wikidata (CC0)" });
        map.addLayer({ id: `vp-infra-${code}`, type: "circle", source: `vp-infra-${code}`, layout: { visibility: "none" }, paint: {
          "circle-radius": code === "airport" ? 8 : 5, "circle-color": "#ffffff", "circle-stroke-width": 2.5,
          "circle-stroke-color": color, "circle-opacity": ["match", ["get", "status"], "operational", 1, 0.6],
        } });
        map.addLayer({ id: `vp-infra-${code}-label`, type: "symbol", source: `vp-infra-${code}`, minzoom: 12, layout: {
          visibility: "none", "text-field": ["concat", ["get", "name"], STATUS_SUFFIX],
          "text-size": 11, "text-offset": [0, 1.1], "text-anchor": "top", "text-font": ["Noto Sans Regular"],
        }, paint: { "text-color": color, "text-halo-color": "#ffffff", "text-halo-width": 1.5 } });
      }

      // Projects with clustering.
      // `rep` = max(weight * 1e6 + badge index) over the cluster → its most widespread developer's badge.
      // Neighbour maps (project page, admin pin tool): no clusters, every project in view is its own faded pin.
      lastDataKey.current = null; // a new (empty) source: the next data update must call setData
      map.addSource("vp-projects", {
        type: "geojson", data: EMPTY_FC, cluster: !faded, clusterRadius: 48, clusterMaxZoom: CLUSTER_MAX_ZOOM, promoteId: "id",
        clusterProperties: { rep: ["max", ["coalesce", ["get", "rep"], 0]] },
      });
      const ON_CLUSTER: maplibregl.FilterSpecification = ["has", "point_count"];
      const STACK_HEAD: maplibregl.FilterSpecification = ["all", ["!", ["has", "point_count"]], [">", ["coalesce", ["get", "sn"], 1], 1], ["==", ["get", "sh"], 1]];
      // Hover halo under a cluster badge.
      map.addLayer({ id: "vp-clusters-halo", type: "circle", source: "vp-projects", filter: ON_CLUSTER, paint: {
        "circle-color": NAVY, "circle-opacity": 0.18, "circle-translate": [6, 6], "circle-translate-anchor": "viewport",
        "circle-radius": ["case", ["boolean", ["feature-state", "hover"], false], 28, 0],
      } });
      // Cluster = the representative developer's badge over a second disc (overlapping pins look).
      map.addLayer({ id: "vp-clusters", type: "symbol", source: "vp-projects", filter: ON_CLUSTER, layout: {
        "icon-image": ["concat", "cbadge|", ["to-string", ["%", ["coalesce", ["get", "rep"], 0], REP_BASE]]],
        "icon-allow-overlap": true, "icon-ignore-placement": true,
      } });
      // Count bubble attached top-right (navy disc, white number).
      const bubble = (id: string, filter: maplibregl.FilterSpecification, text: maplibregl.ExpressionSpecification, at: [number, number]) => {
        map.addLayer({ id: `${id}-bg`, type: "circle", source: "vp-projects", filter, paint: {
          "circle-color": NAVY, "circle-stroke-color": "#ffffff", "circle-stroke-width": 2,
          "circle-radius": ["step", ["to-number", text, 0], 9, 10, 10.5, 100, 12.5],
          "circle-translate": at, "circle-translate-anchor": "viewport",
        } });
        map.addLayer({ id, type: "symbol", source: "vp-projects", filter, layout: {
          "text-field": text, "text-size": 11, "text-font": ["Noto Sans Bold"], "text-allow-overlap": true, "text-ignore-placement": true,
        }, paint: { "text-color": "#ffffff", "text-translate": at, "text-translate-anchor": "viewport" } });
      };
      bubble("vp-cluster-count", ON_CLUSTER, ["to-string", ["get", "point_count_abbreviated"]], [20, -8]);
      // Selection / hover halo under the badge (feature-state can't drive symbol layout).
      map.addLayer({ id: "vp-points-halo", type: "circle", source: "vp-projects", filter: ["!", ["has", "point_count"]], paint: {
        "circle-color": STATUS_COLOR,
        "circle-radius": ["case", ["boolean", ["feature-state", "selected"], false], 26, ["boolean", ["feature-state", "hover"], false], 24, 0],
        "circle-opacity": 0.25,
        "circle-stroke-width": ["case", ["boolean", ["feature-state", "selected"], false], 2, 0],
        "circle-stroke-color": "#1b2333",
      } });
      // Round initials badge with a status-coloured ring (status is also given as text in the label and legend).
      map.addLayer({ id: "vp-points", type: "symbol", source: "vp-projects", filter: ["!", ["has", "point_count"]], layout: {
        "icon-image": ["concat", "badge|", ["to-string", ["coalesce", ["get", "bi"], 0]], "|", ["get", "status"]],
        "icon-size": ["interpolate", ["linear"], ["zoom"], 9, 0.7, 14, faded ? 0.85 : 1],
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      }, paint: faded ? { "icon-opacity": ["case", ["boolean", ["feature-state", "hover"], false], 0.9, 0.42] } : {} });
      // Several projects on one spot (once unclustered): count bubble on the stack's top badge.
      bubble("vp-stack-count", STACK_HEAD, ["to-string", ["get", "sn"]], [14, -14]);
      // Street-level labels: name + status as text, so status is never conveyed by pin colour alone.
      map.addLayer({ id: "vp-points-label", type: "symbol", source: "vp-projects", minzoom: faded ? 16.5 : 15, filter: ["!", ["has", "point_count"]], layout: {
        "text-field": ["concat", ["get", "name"], "\n", STATUS_LABEL_EXPR],
        "text-size": 11, "text-offset": [0, 1.9], "text-anchor": "top", "text-max-width": 12, "text-font": ["Noto Sans Regular"], "text-optional": true,
      }, paint: { "text-color": "#1b2333", "text-halo-color": "#ffffff", "text-halo-width": 1.5, ...(faded ? { "text-opacity": 0.7 } : {}) } });
    };
    // setStyle drops every added image: badges are redrawn on demand here after each basemap switch.
    // (MapLibre 6: `styleimagemissing` listeners can no longer supply the image; the resolver is its replacement.)
    map.setMissingStyleImageResolver((id) => {
      if (id.startsWith("badge|") || id.startsWith("cbadge|")) provideBadge(map, id, badgesRef.current);
    });
    map.on("style.load", () => {
      if (basemapRef.current === "classic") applyClassicPalette(map);
      addOverlays();
      if (modeRef.current === "3d") enable3d(map);
      setStyleGen((g) => g + 1);
    });

    /**
     * Project preview cards (owner requests 2026-11-18):
     *  - desktop (hover-capable pointer): the card opens on HOVER over a pin (short delay), stays open while the
     *    pointer is on the card so its links can be clicked, and closes on leave; a click pins it open;
     *  - narrow screens (< 640 px): a compact bottom card (max 40 % of the viewport) instead of a floating popup,
     *    with a close button; a tap on the map or a swipe down closes it and the map stays usable above it;
     *  - several projects on one spot: the card starts as a list, each entry opens that project's card.
     * Slim pins (main map) load their card details on demand.
     */
    const newTab = () => !!onMapClickRef.current;
    const canHover = () => typeof window.matchMedia === "function" && window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    const isNarrow = () => map.getContainer().clientWidth < 640;
    let current: { key: string; pinned: boolean; sheet: boolean; root: HTMLElement; popup: maplibregl.Popup | null } | null = null;
    let hoverTimer: ReturnType<typeof setTimeout> | null = null;
    let closeTimer: ReturnType<typeof setTimeout> | null = null;
    /** A cluster click zooms in: reported as a user move (the list follows). */
    let clusterMove = false;
    const cancelClose = () => {
      if (closeTimer) clearTimeout(closeTimer);
      closeTimer = null;
    };
    const closeCard = () => {
      cancelClose();
      const c = current;
      current = null;
      if (c?.popup) c.popup.remove();
      if (c?.sheet) {
        setSheetOpen(false);
        sheetBodyRef.current?.replaceChildren();
      }
      if (popupRef.current && popupRef.current === c?.popup) popupRef.current = null;
    };
    closeCardRef.current = closeCard;
    const scheduleClose = () => {
      if (!current || current.pinned) return;
      cancelClose();
      closeTimer = setTimeout(closeCard, 280);
    };

    const fullOf = (p: PointProps): PointProps | null => (isSlim(p) ? cardCache.current.get(Number(p.id)) ?? null : p);
    const loadCards = async (ids: number[]) => {
      const missing = ids.filter((id) => !cardCache.current.has(id));
      if (!missing.length) return;
      try {
        const r = await fetch(`/api/projects/map/cards?ids=${missing.join(",")}`);
        if (!r.ok) return;
        const fc = (await r.json()) as MapFeatureCollection;
        for (const f of fc.features) cardCache.current.set(Number(f.properties.id), f.properties as PointProps);
      } catch {
        // offline: the loading card keeps its project links
      }
    };

    /** Pinned desktop cards: pan just enough to keep the whole card clear of the page's overlays (hover cards never move the map). */
    const fit = (popup: maplibregl.Popup) =>
      requestAnimationFrame(() => {
        const el = popup.getElement();
        if (!el || !popup.isOpen()) return;
        const box = map.getContainer().getBoundingClientRect();
        const r = el.getBoundingClientRect();
        const top = box.top + 64, bottom = box.bottom - 16;
        const left = box.left + 8, right = box.right - 8;
        let dy = 0, dx = 0;
        if (r.top < top) dy = top - r.top;
        else if (r.bottom > bottom) dy = Math.max(bottom - r.bottom, top - r.top);
        if (r.left < left) dx = left - r.left;
        else if (r.right > right) dx = right - r.right;
        if (dx || dy) map.panBy([-dx, -dy], { duration: animMs(250) });
      });

    const openCard = (at: LngLat, stack: PointProps[], opts: { total?: number; pinned: boolean; key: string }) => {
      const total = opts.total ?? stack.length;
      const sheet = isNarrow();
      // A pinned card is never replaced by a hover card.
      if (current?.pinned && !opts.pinned) return;
      if (current && current.key === opts.key && current.sheet === sheet) {
        if (opts.pinned && !current.pinned) {
          current.pinned = true;
          current.root.querySelector<HTMLElement>("[data-stack-back], .vp-stack-item, .vp-card-title")?.focus({ preventScroll: true });
          if (stack.length === 1) onSelectRef.current?.(Number(stack[0].id));
          if (current.popup) fit(current.popup);
        }
        return;
      }
      closeCard();
      const root = document.createElement("div");
      let lastId: string | null = null;
      const state = { key: opts.key, pinned: opts.pinned, sheet, root, popup: null as maplibregl.Popup | null };
      current = state;
      const alive = () => current === state;
      const reposition = () => {
        if (!state.popup) return;
        state.popup.setLngLat(at);
        if (state.pinned) fit(state.popup);
      };
      const focusIn = (sel: string) => {
        if (state.pinned) root.querySelector<HTMLElement>(sel)?.focus({ preventScroll: true });
      };
      const showCard = (p: PointProps) => {
        lastId = String(p.id);
        const full = fullOf(p);
        root.innerHTML = full ? popupHtml(full, at[0], at[1], stack.length, newTab()) : loadingHtml(p, newTab());
        if (state.pinned) onSelectRef.current?.(Number(p.id));
        reposition();
        focusIn("[data-stack-back], .vp-card-title");
        if (!full) {
          void loadCards([Number(p.id)]).then(() => {
            const f = fullOf(p);
            if (!alive() || lastId !== String(p.id) || !f) return;
            const hadFocus = root.contains(document.activeElement);
            root.innerHTML = popupHtml(f, at[0], at[1], stack.length, newTab());
            reposition();
            if (hadFocus) root.querySelector<HTMLElement>("[data-stack-back], .vp-card-title")?.focus({ preventScroll: true });
          });
        }
      };
      const showList = () => {
        root.innerHTML = stackHtml(stack, total);
        reposition();
        const target = (lastId && root.querySelector<HTMLElement>(`[data-stack-id="${CSS.escape(lastId)}"]`)) || root.querySelector<HTMLElement>(".vp-stack-item");
        if (state.pinned) target?.focus({ preventScroll: true });
      };
      root.addEventListener("click", (ev) => {
        const el = ev.target as HTMLElement;
        const item = el.closest<HTMLElement>("[data-stack-id]");
        if (item) {
          state.pinned = true; // choosing in the list keeps the card open
          const p = stack.find((s) => String(s.id) === item.dataset.stackId);
          if (p) showCard(p);
          return;
        }
        if (el.closest("[data-stack-back]")) showList();
      });
      root.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") {
          closeCard();
          map.getCanvas().focus();
        } else if ((ev.key === "ArrowDown" || ev.key === "ArrowUp") && (ev.target as HTMLElement).matches(".vp-stack-item")) {
          // Arrow keys move between list entries (Tab also works: items and links are in reading order).
          const items = [...root.querySelectorAll<HTMLElement>(".vp-stack-item")];
          const i = items.indexOf(ev.target as HTMLElement);
          items[(i + (ev.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
          ev.preventDefault();
        }
      });
      // Hovering the card keeps it open (its links stay clickable); leaving it closes a hover card.
      root.addEventListener("mouseenter", cancelClose);
      root.addEventListener("mouseleave", scheduleClose);
      // Keyboard focus inside a hover card keeps it open.
      root.addEventListener("focusin", () => {
        cancelClose();
        state.pinned = true;
      });

      if (sheet) {
        sheetBodyRef.current?.replaceChildren(root);
        setSheetOpen(true);
        // Keep the tapped pin visible above the card (the card takes at most 40 % of the viewport).
        const pt = map.project(at);
        const h = map.getContainer().clientHeight;
        if (pt.y > h * 0.5) map.panBy([0, pt.y - h * 0.32], { duration: animMs(250) });
      } else {
        // Hover cards open beside the pin, on the side with room (they never move the map); pinned cards sit above it.
        const popup = new maplibregl.Popup({
          offset: 22, maxWidth: "none", className: `vp-card-popup${opts.pinned ? "" : " vp-card-hover"}`,
          focusAfterOpen: false, closeOnClick: true, anchor: opts.pinned ? "bottom" : hoverAnchor(map, at),
        });
        state.popup = popup;
        popupRef.current = popup;
        popup.on("close", () => {
          if (current === state) current = null;
        });
        popup.setLngLat(at).setDOMContent(root).addTo(map);
      }
      if (stack.length > 1) showList();
      else showCard(stack[0]);
    };

    /** Every project drawn under a point (badges overlap exactly when coordinates match). */
    const stackUnder = (point: maplibregl.Point, at: LngLat, fallback: PointProps): PointProps[] => {
      const pad = 6;
      const hits = map.queryRenderedFeatures([[point.x - pad, point.y - pad], [point.x + pad, point.y + pad]], { layers: ["vp-points"] });
      const stack = stackAt(hits.map((h) => ({ geometry: h.geometry, properties: propsOf(h.properties) })), at);
      return stack.length ? stack : [fallback];
    };
    const keyOf = (at: LngLat) => `${at[0].toFixed(6)},${at[1].toFixed(6)}`;

    // "Show on map" from the list: open that project's card (keyboard users reach every card this way).
    openCardRef.current = (id: number) => {
      const f = shownRef.current.find((x) => Number(x.props.id) === id);
      if (!f) return false;
      openCard(f.at, [f.props], { pinned: true, key: `id:${id}` });
      return true;
    };

    map.once("load", () => {
      map.on("click", "vp-clusters", async (e) => {
        const f = e.features?.[0];
        if (!f) return;
        const src = map.getSource("vp-projects") as maplibregl.GeoJSONSource;
        const clusterId = f.properties.cluster_id as number;
        const count = Number(f.properties.point_count) || 0;
        const at = (f.geometry as GeoJSON.Point).coordinates as LngLat;
        const zoom = await src.getClusterExpansionZoom(clusterId);
        // A cluster that cannot split further (beyond clusterMaxZoom, or every leaf on one spot) opens as a list.
        const cannotExpand = zoom > CLUSTER_MAX_ZOOM;
        const leaves = cannotExpand || count <= STACK_LIST_MAX ? await src.getClusterLeaves(clusterId, STACK_LIST_MAX, 0) : [];
        if (cannotExpand || (leaves.length > 1 && allSameSpot(leaves))) {
          const list = stackAt(leaves.map((l) => ({ geometry: l.geometry, properties: propsOf(l.properties) })), (leaves[0].geometry as GeoJSON.Point).coordinates as LngLat, Infinity);
          const spot = allSameSpot(leaves) ? ((leaves[0].geometry as GeoJSON.Point).coordinates as LngLat) : at;
          openCard(spot, list, { total: count, pinned: true, key: `c:${keyOf(spot)}` });
          return;
        }
        clusterMove = true;
        map.easeTo({ center: at, zoom, ...(reducedMotion() ? { duration: 0 } : {}) });
      });
      map.on("click", "vp-points", (e) => {
        const f = e.features?.[0];
        if (!f) return;
        if (hoverTimer) clearTimeout(hoverTimer);
        hoverTimer = null;
        const at = (f.geometry as GeoJSON.Point).coordinates as LngLat;
        openCard(at, stackUnder(e.point, at, propsOf(f.properties)), { pinned: true, key: keyOf(at) });
      });
      // A tap / click on the empty map closes the bottom card (popups close themselves: closeOnClick).
      map.on("click", (e) => {
        if (!current?.sheet) return;
        const layers = ["vp-points", "vp-clusters"].filter((id) => map.getLayer(id));
        if (layers.length && map.queryRenderedFeatures(e.point, { layers }).length) return;
        closeCard();
      });
      for (const id of ["vp-clusters", "vp-points"]) {
        map.on("mouseenter", id, () => (map.getCanvas().style.cursor = "pointer"));
        map.on("mouseleave", id, () => (map.getCanvas().style.cursor = onMapClickRef.current ? "crosshair" : ""));
      }
      if (onMapClickRef.current) map.getCanvas().style.cursor = "crosshair";
      // Desktop: preview card on hover (touch devices keep tap-to-open).
      map.on("mousemove", "vp-points", (e) => {
        if (!canHover() || isNarrow()) return;
        const f = e.features?.[0];
        if (!f) return;
        const at = (f.geometry as GeoJSON.Point).coordinates as LngLat;
        const key = keyOf(at);
        if (current?.key === key) {
          cancelClose();
          return;
        }
        if (hoverTimer) clearTimeout(hoverTimer);
        const point = e.point;
        const props = propsOf(f.properties);
        hoverTimer = setTimeout(() => {
          hoverTimer = null;
          openCard(at, stackUnder(point, at, props), { pinned: false, key });
        }, 140);
      });
      map.on("mouseleave", "vp-points", () => {
        if (hoverTimer) clearTimeout(hoverTimer);
        hoverTimer = null;
        scheduleClose();
      });
      // Faded neighbour pins: a hover raises the pin to full strength.
      let hoverPoint: string | number | null = null;
      if (faded) {
        map.on("mousemove", "vp-points", (e) => {
          const id = e.features?.[0]?.id;
          if (id == null || id === hoverPoint) return;
          if (hoverPoint != null) map.setFeatureState({ source: "vp-projects", id: hoverPoint }, { hover: false });
          hoverPoint = id;
          map.setFeatureState({ source: "vp-projects", id }, { hover: true });
        });
        map.on("mouseleave", "vp-points", () => {
          if (hoverPoint != null && map.getSource("vp-projects")) map.setFeatureState({ source: "vp-projects", id: hoverPoint }, { hover: false });
          hoverPoint = null;
        });
      }
      // Cluster hover halo.
      let hoverCluster: string | number | null = null;
      const clearHover = () => {
        if (hoverCluster != null && map.getSource("vp-projects")) map.setFeatureState({ source: "vp-projects", id: hoverCluster }, { hover: false });
        hoverCluster = null;
      };
      map.on("mousemove", "vp-clusters", (e) => {
        const id = e.features?.[0]?.id;
        if (id == null || id === hoverCluster) return;
        clearHover();
        hoverCluster = id;
        map.setFeatureState({ source: "vp-projects", id }, { hover: true });
      });
      map.on("mouseleave", "vp-clusters", clearHover);

      // Viewport reports (debounced): the explore page loads pins for the view and filters its list by it.
      // A container resize (window resize, browser zoom, DPR re-clamp, a section expanding) fires movestart/moveend
      // without moving the camera: that must not report a new view (it would refetch pins on every zoom step).
      let viewTimer: ReturnType<typeof setTimeout> | null = null;
      let userMove = false;
      let resized = false;
      let reportedCam: string | null = null;
      const camKey = () => {
        const c = map.getCenter();
        return `${c.lng.toFixed(7)},${c.lat.toFixed(7)},${map.getZoom().toFixed(4)},${map.getBearing().toFixed(2)},${map.getPitch().toFixed(2)}`;
      };
      const report = () => {
        const b = map.getBounds();
        reportedCam = camKey();
        onViewChangeRef.current?.([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], userMove);
        userMove = false;
      };
      map.on("resize", () => {
        resized = true;
      });
      map.on("movestart", (e) => {
        if ((e as { originalEvent?: unknown }).originalEvent) userMove = true;
      });
      map.on("moveend", (e) => {
        const resizeOnly = resized && !userMove && !clusterMove && reportedCam !== null && camKey() === reportedCam;
        resized = false;
        if (resizeOnly) return;
        if ((e as { originalEvent?: unknown }).originalEvent || clusterMove) userMove = true;
        clusterMove = false;
        if (viewTimer) clearTimeout(viewTimer);
        viewTimer = setTimeout(report, 350);
      });
      report();
      setReady(true);
    });

    return () => {
      // The pin belongs to this map instance: drop it with the map. (Bug fix 2026-11-18: under React StrictMode,
      // i.e. `next dev`, the first map is destroyed and recreated; the pin used to stay attached to the destroyed
      // map, so it never showed and clicks moved an invisible marker.)
      markerRef.current?.remove();
      markerRef.current = null;
      closeCardRef.current?.();
      closeCardRef.current = null;
      openCardRef.current = null;
      popupRef.current?.remove();
      popupRef.current = null;
      dprQuery?.removeEventListener("change", onDprChange);
      window.removeEventListener("online", onOnline);
      if (hashTimer) clearTimeout(hashTimer);
      window.removeEventListener("focus", retryNowIfPending);
      document.removeEventListener("visibilitychange", retryNowIfPending);
      if (retryTimer) clearTimeout(retryTimer);
      retryTilesRef.current = null;
      lastDataKey.current = null;
      mapRef.current = null;
      map.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- map is created once; props are applied by the effects below
  }, []);

  // Data updates.
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const src = map.getSource("vp-projects") as maplibregl.GeoJSONSource | undefined;
    const raw = (points ?? nbPoints ?? { type: "FeatureCollection", features: [] }) as MapFeatureCollection;
    const exclude = neighbours?.excludeId ?? null;
    const fc: MapFeatureCollection = exclude == null ? raw : { ...raw, features: raw.features.filter((f) => Number(f.properties.id) !== exclude) };
    // Guard: the same points (same ids, positions, payload kind, status and logo) on the same style are not re-sent to the worker.
    let key = `${styleGen}|${fc.features.length}`;
    for (const f of fc.features) {
      const [x, y] = f.geometry.coordinates as LngLat;
      const pr = f.properties as PointProps;
      key += `|${pr.id}:${x}:${y}:${isSlim(pr) ? 1 : 0}:${pr.status}:${pr.logo ?? ""}`;
    }
    if (lastDataKey.current === key) return;
    lastDataKey.current = key;
    const reg = badgesRef.current;
    // Badge index per canonical developer key, and how many shown projects share it (cluster representative).
    const metaOf = (pr: PointProps) => ({
      key: pr.bk || `p:${pr.id}`,
      meta: { ini: pr.ini || developerInitials(pr.developer, String(pr.name ?? "")), logo: logoUsable(pr.logo ?? null) ? pr.logo : null },
    });
    const weight = new Map<string, number>();
    for (const f of fc.features) {
      const k = metaOf(f.properties).key;
      weight.set(k, (weight.get(k) ?? 0) + 1);
    }
    const stacks = stackSizes(fc.features);
    const enriched = {
      ...fc,
      features: fc.features.map((f, i) => {
        const { key, meta } = metaOf(f.properties);
        const bi = reg.idx(key, meta);
        return { ...f, properties: { ...f.properties, ini: meta.ini, bi, rep: repScore(weight.get(key) ?? 1, bi), sn: stacks[i].size, sh: stacks[i].head ? 1 : 0 } };
      }),
    };
    src?.setData(enriched as GeoJSON.FeatureCollection);
    // Remember what is drawn (openCard) and every full card payload (no refetch on hover).
    shownRef.current = fc.features.map((f) => ({ at: f.geometry.coordinates as LngLat, props: f.properties as PointProps }));
    for (const f of fc.features) if (!isSlim(f.properties as PointProps)) cardCache.current.set(Number(f.properties.id), f.properties as PointProps);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- excludeId is fixed per map
  }, [points, nbPoints, ready, styleGen]);

  // Neighbour pins: bbox-limited loads from the map API as the view moves (debounced; skipped while zoomed out).
  const nbMinZoom = neighbours?.minZoom ?? 12;
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !faded) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let ctrl: AbortController | null = null;
    let loaded: [number, number, number, number] | null = null;
    const load = () => {
      if (map.getZoom() < nbMinZoom) return;
      const b = map.getBounds();
      const [w, s, e, n] = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
      if (loaded && w >= loaded[0] && s >= loaded[1] && e <= loaded[2] && n <= loaded[3]) return;
      // Load a padded box so small pans need no new request.
      const pw = (e - w) * 0.5, ph = (n - s) * 0.5;
      const box: [number, number, number, number] = [w - pw, s - ph, e + pw, n + ph];
      ctrl?.abort();
      ctrl = new AbortController();
      fetch(`/api/projects/map?bbox=${box.map((x) => x.toFixed(5)).join(",")}`, { signal: ctrl.signal })
        .then((r) => (r.ok ? (r.json() as Promise<MapFeatureCollection>) : null))
        .then((fc) => {
          if (!fc || mapRef.current !== map) return;
          loaded = box;
          setNbPoints(fc);
        })
        .catch(() => {});
    };
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(load, 250);
    };
    load();
    map.on("moveend", schedule);
    return () => {
      map.off("moveend", schedule);
      if (timer) clearTimeout(timer);
      ctrl?.abort();
    };
  }, [ready, faded, nbMinZoom]);

  // Selected / highlighted feature state.
  const prevSel = useRef<number | null>(null);
  const prevHi = useRef<number | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const set = (id: number | null, key: "selected" | "hover", prev: React.MutableRefObject<number | null>) => {
      if (prev.current != null) map.setFeatureState({ source: "vp-projects", id: prev.current }, { [key]: false });
      if (id != null) map.setFeatureState({ source: "vp-projects", id }, { [key]: true });
      prev.current = id;
    };
    set(selectedId ?? null, "selected", prevSel);
    set(highlightId ?? null, "hover", prevHi);
  }, [selectedId, highlightId, ready, points, styleGen]);

  // Single marker mode: a map-pin with the developer badge. DOM markers survive basemap (style) switches.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!marker) {
      markerRef.current?.remove();
      markerRef.current = null;
      return;
    }
    const m = markerRef.current;
    if (!m || (m as unknown as { _map?: maplibregl.Map })._map !== map) {
      m?.remove();
      const el = pinElement(marker, draggableMarker);
      const mk = new maplibregl.Marker({ element: el, anchor: "bottom", draggable: draggableMarker }).setLngLat([marker.lng, marker.lat]).addTo(map);
      mk.on("dragend", () => {
        const ll = mk.getLngLat();
        onMarkerDragRef.current?.(ll.lng, ll.lat);
      });
      markerRef.current = mk;
    } else {
      m.setLngLat([marker.lng, marker.lat]);
      m.setDraggable(draggableMarker);
      updatePinElement(m.getElement(), marker, draggableMarker);
    }
  }, [marker, draggableMarker]);

  // Views panel (small maps): Escape closes it and focus returns to its button.
  useEffect(() => {
    if (!viewsOpen) return;
    viewsPanelRef.current?.querySelector<HTMLElement>("input, a, button")?.focus();
  }, [viewsOpen]);
  const closeViews = () => {
    setViewsOpen(false);
    viewsBtnRef.current?.focus();
  };

  // Layer visibility (infra data is fetched on first toggle).
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    if (!map.getLayer("vp-district-line")) return;
    if (lastStyleGen.current !== styleGen) {
      // New style = new (empty) overlay sources: infra data must be fetched again.
      lastStyleGen.current = styleGen;
      loadedInfra.current.clear();
    }
    const vis = (on: boolean) => (on ? "visible" : "none");
    map.setLayoutProperty("vp-district-line", "visibility", vis(layers.districts));
    map.setLayoutProperty("vp-taluka-line", "visibility", vis(layers.talukas));
    for (const { code } of INFRA_POINTS) {
      const on = layers[code];
      const src = map.getSource(`vp-infra-${code}`) as maplibregl.GeoJSONSource | undefined;
      if (on && src && !loadedInfra.current.has(code)) {
        loadedInfra.current.add(code);
        src.setData(`/api/infra?layer=${code}`);
      }
      map.setLayoutProperty(`vp-infra-${code}`, "visibility", vis(on));
      map.setLayoutProperty(`vp-infra-${code}-label`, "visibility", vis(on));
    }
    // Highways: fetched here (not by URL) so an empty result can be reported honestly in the menu.
    const hwSrc = map.getSource("vp-infra-highway") as maplibregl.GeoJSONSource | undefined;
    if (layers.highway && hwSrc && !loadedInfra.current.has("highway")) {
      loadedInfra.current.add("highway");
      fetch("/api/infra?layer=highway")
        .then((r) => {
          if (!r.ok) throw new Error(String(r.status));
          return r.json() as Promise<GeoJSON.FeatureCollection>;
        })
        .then((fc) => {
          const features = Array.isArray(fc?.features) ? fc.features : [];
          if (mapRef.current === map) hwSrc.setData({ type: "FeatureCollection", features });
          setHighwayState(features.length ? "ok" : "empty");
        })
        .catch(() => {
          loadedInfra.current.delete("highway"); // allow a retry on the next toggle
          setHighwayState("error");
        });
    }
    for (const id of ["vp-infra-highway-casing", "vp-infra-highway", "vp-infra-highway-planned", "vp-infra-highway-label"]) {
      map.setLayoutProperty(id, "visibility", vis(layers.highway));
    }
  }, [layers, ready, styleGen]);

  // Dark basemaps (dark/fiord/satellite): light boundary lines and labels so they stay visible.
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !map.getLayer("vp-district-line")) return;
    const dark = BASEMAPS.find((b) => b.id === basemap)?.dark ?? false;
    map.setPaintProperty("vp-district-line", "line-color", dark ? "#e2e8f0" : "#1b2333");
    map.setPaintProperty("vp-taluka-line", "line-color", dark ? "#cbd5e1" : "#4a5263");
    map.setPaintProperty("vp-points-label", "text-color", dark ? "#ffffff" : "#1b2333");
    map.setPaintProperty("vp-points-label", "text-halo-color", dark ? "rgba(0,0,0,0.8)" : "#ffffff");
  }, [basemap, ready, styleGen]);

  // Terrain relief shading (2D hillshade from open terrain tiles), independent of the 3D view.
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !map.getStyle()) return;
    if (relief) {
      if (!map.getSource("vp-relief-src")) map.addSource("vp-relief-src", TERRAIN_SOURCE);
      if (!map.getLayer("vp-relief")) {
        map.addLayer(
          { id: "vp-relief", type: "hillshade", source: "vp-relief-src", paint: { "hillshade-exaggeration": 0.45, "hillshade-shadow-color": "#5b6b85", "hillshade-highlight-color": "#ffffff" } },
          map.getLayer("vp-district-line") ? "vp-district-line" : undefined,
        );
      }
    } else if (map.getLayer("vp-relief")) {
      map.removeLayer("vp-relief");
    }
  }, [relief, ready, styleGen]);

  const changeBasemap = useCallback((id: BasemapId) => {
    const map = mapRef.current;
    const b = BASEMAPS.find((x) => x.id === id);
    if (!map || !b) return;
    setBasemap(id);
    basemapRef.current = id;
    try {
      if (hasConsent("preferences")) window.localStorage.setItem(BASEMAP_KEY, id);
    } catch {
      // storage unavailable - choice lasts for this page only
    }
    map.setStyle(b.style(), { diff: false });
  }, []);

  const toggle = useCallback(
    (next: MapMode) => {
      const map = mapRef.current;
      if (!map || !ready || next === mode) return;
      if (next === "3d") enable3d(map);
      else disable3d(map);
      modeRef.current = next;
      setMode(next);
    },
    [mode, ready],
  );

  const setLayer = (key: LayerKey, on: boolean) => {
    if (key === "highway" && on && !loadedInfra.current.has("highway")) setHighwayState("loading");
    setLayers((l) => ({ ...l, [key]: on }));
  };

  const highwayHint =
    highwayState === "loading" ? "(loading…)" : highwayState === "empty" ? "(no data yet)" : highwayState === "error" ? "(unavailable)" : null;

  const rowCls = "tap flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-ink hover:bg-surface-2";
  const checkCls = "h-4 w-4 shrink-0 accent-accent";

  return (
    <div className={`relative h-full w-full ${className}`} data-sheet-open={sheetOpen || undefined}>
      <div ref={container} className="h-full w-full" aria-label={label} role="region" data-map-mode={mode} data-map-ready={ready} data-neighbours={faded ? (nbPoints?.features.length ?? 0) : undefined} />

      {/* Narrow screens: the project preview as a compact bottom card (max 40 % of the viewport), not a popup. */}
      <div
        ref={sheetRef}
        role="region"
        aria-label="Selected project"
        hidden={!sheetOpen}
        data-map-sheet
        className="vp-sheet absolute inset-x-2 bottom-2 z-50 flex max-h-[40dvh] flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-lg"
        onKeyDown={(e) => {
          if (e.key === "Escape") closeCardRef.current?.();
        }}
        onPointerDown={(e) => {
          if (e.pointerType === "mouse") return;
          swipeRef.current = { y: e.clientY, t: Date.now() };
        }}
        onPointerUp={(e) => {
          const s = swipeRef.current;
          swipeRef.current = null;
          // A downward swipe (40+ px, content scrolled to the top) closes the card.
          if (s && e.clientY - s.y > 40 && Date.now() - s.t < 800 && (sheetBodyRef.current?.scrollTop ?? 0) <= 0) closeCardRef.current?.();
        }}
        onPointerCancel={() => (swipeRef.current = null)}
      >
        <div className="flex shrink-0 items-center justify-between gap-2 pl-3">
          <span aria-hidden className="mx-auto mt-1.5 h-1 w-10 rounded-full bg-line-strong" />
          <button
            type="button"
            onClick={() => closeCardRef.current?.()}
            className={btn({ variant: "ghost", size: "sm", className: "h-11 w-11 shrink-0 px-0" })}
          >
            <X size={20} aria-hidden />
            <span className="sr-only">Close project preview</span>
          </button>
        </div>
        <div ref={sheetBodyRef} className="-mt-3 min-h-0 overflow-y-auto overscroll-contain" />
      </div>

      {/* Controls: top-right, clear of the search box. */}
      <div className="absolute right-3 top-3 z-10 flex flex-col items-end gap-2">
        <div role="group" aria-label="Map view" className="flex overflow-hidden rounded-md border border-line bg-surface shadow-sm">
          {(["2d", "3d"] as const).map((m) => {
            const Icon = m === "2d" ? MapTrifold : Cube;
            const on = mode === m;
            return (
              <button
                key={m}
                type="button"
                onClick={() => toggle(m)}
                disabled={!ready}
                aria-pressed={on}
                className={btn({ variant: on ? "primary" : "ghost", size: "md", className: "rounded-none px-3" })}
              >
                <Icon size={16} weight={on ? "fill" : "regular"} aria-hidden className="hidden sm:block" />
                {m.toUpperCase()}
              </button>
            );
          })}
        </div>

        {showLayerControls && (
          <details
            ref={layersRef}
            className="group relative"
            onKeyDown={(e) => {
              if (e.key === "Escape" && layersRef.current?.open) {
                layersRef.current.open = false;
                layersRef.current.querySelector("summary")?.focus();
              }
            }}
          >
            <summary className={btn({ variant: "secondary", size: "md", className: "list-none px-3 shadow-sm [&::-webkit-details-marker]:hidden" })}>
              <Stack size={20} aria-hidden />
              <span className="sr-only sm:not-sr-only">Layers</span>
              <CaretDown size={16} aria-hidden className="hidden transition-transform duration-150 group-open:rotate-180 sm:block" />
            </summary>
            <div className="absolute right-0 top-full mt-2 w-64 space-y-3 rounded-lg border border-line bg-surface p-3 shadow-lg">
              <fieldset>
                <legend className={`${sectionLabelCls} mb-1 px-2`}>Map style</legend>
                {BASEMAPS.map((b) => (
                  <label key={b.id} className={rowCls}>
                    <input type="radio" name="vp-basemap" className={checkCls} checked={basemap === b.id} onChange={() => changeBasemap(b.id)} />
                    {b.label}
                  </label>
                ))}
                <label className={rowCls}>
                  <input type="checkbox" className={checkCls} checked={relief} onChange={(e) => setRelief(e.target.checked)} />
                  Terrain relief shading
                </label>
                <p className="px-2 pt-1 text-[11px] leading-snug text-ink-3">3D (top) adds terrain height and building heights. Satellite: free 2016 imagery (10 m), not building-level.</p>
              </fieldset>
              <fieldset className="border-t border-line pt-3">
                <legend className={`${sectionLabelCls} mb-1 px-2`}>Boundaries</legend>
                <label className={rowCls}>
                  <input type="checkbox" className={checkCls} checked={layers.districts} onChange={(e) => setLayer("districts", e.target.checked)} />
                  <span aria-hidden className="w-4 border-t-2 border-dashed border-ink/60" />
                  District boundaries
                </label>
                <label className={rowCls}>
                  <input type="checkbox" className={checkCls} checked={layers.talukas} onChange={(e) => setLayer("talukas", e.target.checked)} />
                  <span aria-hidden className="w-4 border-t-2 border-dotted border-ink-2/70" />
                  <span>Taluka boundaries <span className="text-xs text-ink-3">(partial)</span></span>
                </label>
              </fieldset>
              <fieldset className="border-t border-line pt-3">
                <legend className={`${sectionLabelCls} mb-1 px-2`}>Transport</legend>
                <label className={rowCls}>
                  <input type="checkbox" className={checkCls} checked={layers.highway} onChange={(e) => setLayer("highway", e.target.checked)} />
                  <span aria-hidden className="h-1 w-4 shrink-0 rounded-full bg-navy-2" />
                  <span>
                    Highways
                    {layers.highway && highwayHint && <span className="ml-1 text-xs text-ink-3">{highwayHint}</span>}
                  </span>
                </label>
                {INFRA_POINTS.map(({ code, label, color }) => (
                  <label key={code} className={rowCls}>
                    <input type="checkbox" className={checkCls} checked={layers[code]} onChange={(e) => setLayer(code, e.target.checked)} />
                    <span aria-hidden className="mx-0.5 h-3 w-3 shrink-0 rounded-full border-[2.5px] bg-surface" style={{ borderColor: color }} />
                    {label}
                  </label>
                ))}
              </fieldset>
              <p className="px-2 text-xs text-ink-3">Stations: Wikidata (CC0), indicative. Faded or dashed means under construction or proposed.</p>
            </div>
          </details>
        )}

        {!showLayerControls && (
          <button
            ref={viewsBtnRef}
            type="button"
            aria-expanded={viewsOpen}
            aria-controls={viewsId}
            onClick={() => setViewsOpen((o) => !o)}
            className={btn({ variant: "secondary", size: "md", className: "px-3 shadow-sm" })}
          >
            <Stack size={20} aria-hidden />
            Views
          </button>
        )}

        {mode === "3d" && (
          <p className="pointer-events-none hidden max-w-[220px] rounded-md border border-line bg-surface px-2 py-1 text-xs text-ink-2 shadow-sm md:block">
            3D: right-drag (or two-finger drag) to tilt and rotate. Zoom in for buildings.
          </p>
        )}
      </div>

      {/* Small maps: every view in one panel (basemaps incl. satellite, relief, street-level link-outs). */}
      {!showLayerControls && (
        <div
          id={viewsId}
          ref={viewsPanelRef}
          role="group"
          aria-label="Map views"
          hidden={!viewsOpen}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              closeViews();
            }
          }}
          className="absolute inset-2 z-20 overflow-y-auto rounded-lg border border-line bg-surface p-3 shadow-lg"
        >
          <div className="flex items-start justify-between gap-2">
            <p className={`${sectionLabelCls} pt-1`}>Map views</p>
            <button type="button" onClick={closeViews} className={btn({ variant: "ghost", size: "sm", className: "-mr-1 -mt-1 h-11 w-11 px-0" })}>
              <X size={20} aria-hidden />
              <span className="sr-only">Close map views</span>
            </button>
          </div>
          <div className="mt-1 grid gap-3 sm:grid-cols-2">
            <fieldset>
              <legend className="mb-1 px-2 text-xs font-medium text-ink-2">Map style</legend>
              {BASEMAPS.map((b) => (
                <label key={b.id} className={rowCls}>
                  <input type="radio" name={`${viewsId}-basemap`} className={checkCls} checked={basemap === b.id} onChange={() => changeBasemap(b.id)} />
                  {b.label}
                </label>
              ))}
              <label className={rowCls}>
                <input type="checkbox" className={checkCls} checked={relief} onChange={(e) => setRelief(e.target.checked)} />
                Terrain relief shading
              </label>
            </fieldset>
            <div className="space-y-2">
              <p className="px-2 text-xs font-medium text-ink-2">Street level (opens in a new tab)</p>
              {marker ? (
                <div className="flex flex-wrap gap-2 px-2">
                  {streetLevelLinks(marker.lat, marker.lng).slice(0, 2).map((l) => (
                    <a key={l.label} href={l.href} target="_blank" rel="noopener noreferrer" className={btn({ variant: "secondary", size: "md" })}>
                      {l.label === "Google Street View" ? "Street View" : l.label}
                      <ArrowSquareOut size={16} aria-hidden />
                      <span className="sr-only">(opens in a new tab)</span>
                    </a>
                  ))}
                </div>
              ) : (
                <p className="px-2 text-xs text-ink-3">Place a pin first.</p>
              )}
              <p className="px-2 text-[11px] leading-snug text-ink-3">
                {process.env.NEXT_PUBLIC_SATELLITE_TILES
                  ? "Satellite: licensed imagery."
                  : "Satellite: free 2016 imagery at 10 m resolution, not building-level. A licensed provider can be set in NEXT_PUBLIC_SATELLITE_TILES."}{" "}
                3D (top) adds terrain and building heights. Street View helps confirm the building.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Status legend: always visible on desktop, collapsible on mobile. */}
      {legendOn && (
        <div className={`absolute z-10 flex flex-col items-start gap-2 ${legendClassName}`}>
          <div
            id={legendId}
            role="group"
            aria-label="Map legend"
            className={`${legendOpen ? "block" : "hidden"} w-56 rounded-lg border border-line bg-surface p-3 shadow-sm md:block`}
          >
            <p className={sectionLabelCls}>Project status</p>
            <ul className="mt-2 space-y-1.5">
              {LEGEND.map((l) => (
                <li key={l.label} className="flex items-center gap-2 text-xs text-ink">
                  <span aria-hidden className={`h-3 w-3 shrink-0 rounded-full border-2 border-white ring-1 ring-ink/20 ${l.swatch}`} />
                  {l.label}
                </li>
              ))}
              <li className="flex items-center gap-2 text-xs text-ink">
                <span aria-hidden className="relative h-3 w-3 shrink-0 rounded-full border-2 border-navy bg-surface"><span className="absolute -right-1.5 -top-1.5 h-2 w-2 rounded-full bg-navy" /></span>
                Several projects: developer badge with a count
              </li>
            </ul>
            <p className="mt-2 border-t border-line pt-2 text-xs text-ink-2">
              Pins use verified locations, or indicative ones from MahaRERA geotags and OpenStreetMap. Where the site is not known, the pin marks the middle of the PIN code or locality and is labelled approximate. Projects with a pending location are listed, not pinned.
            </p>
          </div>
          <button
            type="button"
            aria-expanded={legendOpen}
            aria-controls={legendId}
            onClick={() => setLegendOpen((o) => !o)}
            className={btn({ variant: "secondary", size: "sm", className: "shadow-sm md:hidden" })}
          >
            <Info size={16} aria-hidden />
            Legend
            {legendOpen ? <CaretDown size={16} aria-hidden /> : <CaretUp size={16} aria-hidden />}
          </button>
        </div>
      )}

      {error && (
        <p role="status" className="absolute inset-x-3 top-28 z-10 mx-auto flex w-fit max-w-sm items-center gap-2 rounded-md border border-danger/30 bg-surface px-3 py-2 text-sm text-danger shadow-sm">
          <WarningCircle size={16} aria-hidden className="shrink-0" />
          {error}
          <button type="button" onClick={() => retryTilesRef.current?.()} className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-medium underline underline-offset-2 hover:bg-danger/10">
            <ArrowsClockwise size={14} aria-hidden />
            Retry
          </button>
        </p>
      )}
    </div>
  );
});
