import path from "node:path";

/** data/raw/geoverify at the repository root (scripts run from apps/web). */
export const GEOVERIFY_DIR = path.resolve(process.cwd(), "..", "..", "data", "raw", "geoverify");
export const OSM_FEATURES_FILE = path.join(GEOVERIFY_DIR, "osm-mmr-features.json");
export const OSM_REFERENCE_FILE = path.join(GEOVERIFY_DIR, "osm-mmr-reference.json");
export const SITE_CACHE_DIR = path.join(GEOVERIFY_DIR, "sites");
/** Same generic product token as the enrichment crawler (robots.txt groups match on it). */
export const USER_AGENT = "MMR-Property-Map/0.1 (open-data research)";
