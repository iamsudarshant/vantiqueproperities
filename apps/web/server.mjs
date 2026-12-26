/**
 * Production server (2026-12-27): Next.js behind Brotli compression. Next's own compression only does gzip, and the
 * Coolify proxy (Traefik) picks gzip whenever a browser offers both, so the app compresses here: Brotli (quality 4,
 * fast enough for dynamic pages) when the browser accepts it, else gzip. Traefik passes an already-encoded response
 * through unchanged. Streaming still works: Next calls res.flush() after each chunk, which this middleware provides.
 * Images (AVIF/WebP/JPEG) and other incompressible types are skipped by type; bodies under 1 KB are left as they are.
 *
 * Started by start.sh. NEXT_SERVER=builtin falls back to `next start` (then set NEXT_COMPRESS=1 for gzip).
 */
import compression from "compression";
import { createServer } from "node:http";
import next from "next";

const port = Number(process.env.PORT || 3000);
const hostname = process.env.BIND_HOST || "0.0.0.0";
const app = next({ dev: false, dir: import.meta.dirname, hostname, port });
const handle = app.getRequestHandler();
const compress = compression({ threshold: 1024 });

await app.prepare();
const server = createServer((req, res) => {
  compress(req, res, () => {
    handle(req, res).catch((err) => {
      console.error("[server] unhandled request error", err);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end("Internal Server Error");
      }
    });
  });
});
// Keep-alive behind a reverse proxy: longer than Traefik's idle timeout so the proxy closes first.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
// requestTimeout stays at Node's default (300 s for receiving a whole request): large admin uploads need it.
server.listen(port, hostname, () => console.log(`[server] Next.js listening on http://${hostname}:${port} (Brotli/gzip compression)`));

const shutdown = (signal) => {
  console.log(`[server] ${signal}: closing`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 10_000).unref();
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
