/** Offline MapLibre style (tiles, fonts, sprites bundled in the app, read through the offline:// protocol). */
import maplibregl from "maplibre-gl";
import { layers, namedFlavor } from "@protomaps/basemaps";

const BASE = new URL(".", location.href).href;
let registered = false;

function register() {
  if (registered) return;
  registered = true;
  // Offline assets are read on the main thread (works under Capacitor's https:// and capacitor:// schemes alike).
  maplibregl.addProtocol("offline", async (params) => {
    const url = BASE + params.url.slice("offline://".length);
    try {
      const r = await fetch(url);
      if (!r.ok) return { data: params.type === "json" ? {} : new ArrayBuffer(0) };
      if (params.type === "json") return { data: await r.json() };
      return { data: await r.arrayBuffer() };
    } catch {
      return { data: params.type === "json" ? {} : new ArrayBuffer(0) };
    }
  });
}

export const MAP_BOUNDS: [[number, number], [number, number]] = [[68, 15], [78, 23]];

export function mapStyle(): maplibregl.StyleSpecification {
  register();
  return {
    version: 8,
    glyphs: "offline://basemap/fonts/{fontstack}/{range}.pbf",
    sprite: "offline://basemap/sprites/light",
    sources: {
      protomaps: {
        type: "vector",
        tiles: ["offline://tiles/{z}/{x}/{y}.mvt"],
        minzoom: 0,
        maxzoom: 15,
        attribution: "Offline map · © OpenStreetMap contributors (ODbL) · Protomaps",
      },
    },
    layers: layers("protomaps", namedFlavor("light"), { lang: "en" }),
  };
}
