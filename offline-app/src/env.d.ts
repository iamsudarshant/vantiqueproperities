/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Build-time default server address (Settings → Server address), e.g. https://app.example.com. Empty when unset. */
  readonly VITE_DEFAULT_SERVER_URL?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** Injected by vite.config.ts at build time. */
declare const __BUILD_TIME__: string;
declare const __EXPIRY_DAYS__: number;
