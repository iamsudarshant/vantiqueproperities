// Copies MapLibre's self-contained worker into public/ so it is served same-origin.
// MapLibre 6 + Next bundling cannot resolve the worker URL automatically.
import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(root, "node_modules", "maplibre-gl", "dist", "maplibre-gl-worker.mjs");
const destDir = path.join(root, "public", "vendor", "maplibre");
mkdirSync(destDir, { recursive: true });
copyFileSync(src, path.join(destDir, "maplibre-gl-worker.mjs"));
console.log("maplibre worker copied to public/vendor/maplibre/");
