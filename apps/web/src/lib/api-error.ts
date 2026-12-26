/**
 * Consistent API error responses (2026-12-27): `{ "error": "<message for people>", "code": "<machine code>" }` with
 * the matching HTTP status. withApiErrors wraps a route handler so an unexpected exception is recorded
 * (lib/errors/track) and answered with a JSON 500 instead of an empty body.
 */
import { recordError } from "@/lib/errors/track";

export type ApiErrorCode = "bad_request" | "unauthorized" | "forbidden" | "not_found" | "too_many_requests" | "payload_too_large" | "internal";

const STATUS: Record<ApiErrorCode, number> = {
  bad_request: 400, unauthorized: 401, forbidden: 403, not_found: 404, payload_too_large: 413, too_many_requests: 429, internal: 500,
};

export function apiError(code: ApiErrorCode, message: string, headers?: HeadersInit): Response {
  return Response.json({ error: message, code }, { status: STATUS[code], headers: { "Cache-Control": "no-store", ...Object.fromEntries(new Headers(headers)) } });
}

export function withApiErrors<A extends unknown[]>(handler: (req: Request, ...rest: A) => Promise<Response>) {
  return async (req: Request, ...rest: A): Promise<Response> => {
    try {
      return await handler(req, ...rest);
    } catch (e) {
      // Next.js control flow (redirect(), notFound(), dynamic bail-outs) must propagate.
      if (e && typeof e === "object" && "digest" in e && typeof (e as { digest: unknown }).digest === "string" && /^(NEXT_|DYNAMIC_SERVER_USAGE|BAILOUT)/.test((e as { digest: string }).digest)) throw e;
      const err = e instanceof Error ? e : new Error(String(e));
      await recordError({ source: "server", message: err.message, stack: err.stack, path: new URL(req.url).pathname, userAgent: req.headers.get("user-agent") });
      return apiError("internal", "Something went wrong on our side. Please try again in a moment.");
    }
  };
}
