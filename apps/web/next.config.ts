import type { NextConfig } from "next";
import path from "node:path";

// Pin the project root to apps/web. Without this, a package-lock.json in the parent folder (C:\xampp\htdocs\VPapp)
// makes Next infer that folder as the workspace root; Turbopack then sends an HMR "restart" on every connect and
// the browser reloads in an endless "HMR hash mismatch" loop (2026-12-09).
const APP_ROOT = path.resolve(__dirname);

const isDev = process.env.NODE_ENV !== "production";
const s3Origin = (() => {
  try {
    return process.env.S3_PUBLIC_BASE_URL ? new URL(process.env.S3_PUBLIC_BASE_URL).origin : "";
  } catch {
    return "";
  }
})();

// Map tiles/styles/glyphs (OpenFreeMap) and terrain tiles (AWS Open Data) are fetched by the MapLibre worker.
const SAT_ORIGIN = (() => {
  try {
    return process.env.NEXT_PUBLIC_SATELLITE_TILES ? new URL(process.env.NEXT_PUBLIC_SATELLITE_TILES.replace(/[{}]/g, "")).origin : "";
  } catch {
    return "";
  }
})();
// Basemap tiles/styles/glyphs (OpenFreeMap), terrain (AWS Open Data), free satellite (EOX Sentinel-2 2016).
const MAP_ORIGINS = ["https://tiles.openfreemap.org", "https://s3.amazonaws.com", "https://tiles.maps.eox.at", SAT_ORIGIN].filter(Boolean).join(" ");

const csp = [
  "default-src 'self'",
  // Next.js needs inline bootstrap scripts; dev additionally needs eval for fast refresh.
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: ${MAP_ORIGINS} ${s3Origin}`.trim(),
  // Project videos (uploads or S3) and the in-app camera's recording preview (blob:).
  `media-src 'self' blob: ${s3Origin}`.trim(),
  `connect-src 'self' ${MAP_ORIGINS}${isDev ? " ws: wss:" : ""}`,
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "frame-src https://www.youtube-nocookie.com",
  "frame-ancestors 'self'",
  "form-action 'self'",
  "base-uri 'self'",
  "object-src 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  // camera + microphone: staff photo/video capture in admin (2026-12-16); geolocation: GPS pins and "near me".
  { key: "Permissions-Policy", value: "camera=(self), microphone=(self), geolocation=(self)" },
  // Isolates our window from cross-origin openers (tab-nabbing, XS-Leaks). Same-origin popups still work.
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "X-Permitted-Cross-Domain-Policies", value: "none" },
  // HSTS without `preload` (owner decision 14): opt into the preload list only once every subdomain is HTTPS-only.
  ...(isDev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }]),
];

/** Private, signed-in surfaces: never indexed, never cached by browsers or shared caches (contract C11). */
const privatePageHeaders = [
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
  { key: "Cache-Control", value: "no-store, max-age=0" },
];

// Dev-only: let a VS Code port-forward (Microsoft dev tunnels, *.devtunnels.ms) reach the dev server and its
// server actions, so the app can be shared with another developer (owner request 2026-11-18). Not used in production.
const DEV_TUNNEL_ORIGINS = isDev ? ["*.devtunnels.ms"] : [];

const nextConfig: NextConfig = {
  // Optional separate build dir (perf measurement builds next to a running dev server / another build).
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  poweredByHeader: false,
  // Compression is left to the reverse proxy (Coolify Traefik), which picks Brotli or zstd when the browser offers
  // them; Next.js itself only does gzip, and a gzipped response is passed through as is. Set NEXT_COMPRESS=1 when
  // the app runs without a compressing proxy in front.
  compress: process.env.NEXT_COMPRESS === "1",
  images: {
    // Uploaded photos and logos (lib/image-url optimizedSrc): AVIF / WebP at the requested width, cached 30 days.
    formats: ["image/avif", "image/webp"],
    // Uploads, plus the brand images used with next/image (header and footer wordmarks).
    localPatterns: [
      { pathname: "/uploads/**", search: "" },
      { pathname: "/brand/**", search: "" },
    ],
    minimumCacheTTL: 2_592_000,
  },
  turbopack: { root: APP_ROOT },
  outputFileTracingRoot: APP_ROOT,
  allowedDevOrigins: DEV_TUNNEL_ORIGINS,
  experimental: {
    // Registry CSV uploads in the admin importer (~7.5 MB today).
    serverActions: { bodySizeLimit: "26mb", allowedOrigins: DEV_TUNNEL_ORIGINS },
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // Our resources may be embedded by our own site only; uploads (project images, og:image) stay embeddable
      // cross-origin so link previews keep working. MapLibre tiles are cross-origin *requests*, unaffected by CORP.
      { source: "/((?!uploads/).*)", headers: [{ key: "Cross-Origin-Resource-Policy", value: "same-site" }] },
      { source: "/uploads/:path*", headers: [{ key: "Cross-Origin-Resource-Policy", value: "cross-origin" }] },
      // Uploaded files: never sniff, never execute.
      { source: "/uploads/:path*", headers: [{ key: "Content-Security-Policy", value: "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox" }] },
      // Signed-in areas: noindex + no-store. robots.txt, sitemap.xml and llms.txt get no X-Robots-Tag at all.
      { source: "/admin/:path*", headers: privatePageHeaders },
      { source: "/account/:path*", headers: privatePageHeaders },
      { source: "/login", headers: privatePageHeaders },
      { source: "/login/:path*", headers: privatePageHeaders },
      { source: "/api/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex" }] },
    ];
  },
};

export default nextConfig;
