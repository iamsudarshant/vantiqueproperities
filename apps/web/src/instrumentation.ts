/**
 * Next.js instrumentation (2026-12-27): every unhandled error in a page, layout, route handler or server action is
 * recorded by lib/errors/track (app_errors table + a JSON log line).
 */
import type { Instrumentation } from "next";

export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const e = err as Error & { digest?: string };
  const { recordError } = await import("./lib/errors/track");
  await recordError({
    source: "server",
    message: `${e?.message ?? String(err)} [${context.routerKind} ${context.routeType} ${context.routePath}]`,
    stack: e?.stack ?? null,
    path: request.path,
    digest: e?.digest ?? null,
    userAgent: (request.headers["user-agent"] as string | undefined) ?? null,
  });
};
