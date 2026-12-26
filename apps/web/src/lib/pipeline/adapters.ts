/**
 * Adapter manifest: the ONE place where adapter modules are imported so they register with the orchestrator
 * (both the CLI and /admin/pipeline call `loadAdapters()` before running).
 *
 * To plug in an adapter, add a line to ADAPTER_MODULES, e.g.
 *     () => import("@/lib/rera-profile/pipeline-adapter"),
 * where that module calls `registerAgent({...})` at top level. See docs/PIPELINE.md → "How to write an adapter".
 *
 * The CLI can also load adapters without editing this file: `npm run pipeline:run -- --adapter src/lib/x/adapter.ts`.
 */
const ADAPTER_MODULES: (() => Promise<unknown>)[] = [
  // () => import("@/lib/<agent>/pipeline-adapter"),
  () => import("@/lib/legal/pipeline-adapter"), // Agent E: IBBI lists (docs/LEGAL_RECORDS.md)
];

let loaded: Promise<void> | null = null;

export function loadAdapters(): Promise<void> {
  loaded ??= Promise.all(ADAPTER_MODULES.map((m) => m())).then(() => undefined);
  return loaded;
}
