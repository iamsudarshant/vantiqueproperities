import { z } from "zod";
import { apiError, withApiErrors } from "@/lib/api-error";
import { recordError } from "@/lib/errors/track";
import { limitOrNull } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const MAX_BYTES = 16 * 1024;
const schema = z.object({
  message: z.string().min(1).max(1000),
  stack: z.string().max(8000).optional().nullable(),
  path: z.string().max(500).optional().nullable(),
  digest: z.string().max(100).optional().nullable(),
});

/**
 * POST /api/client-errors: a browser error (components/ErrorReporter, app/error.tsx, app/global-error.tsx),
 * recorded by lib/errors/track. 20 per visitor per minute; at most 16 KB; same-origin only.
 */
export const POST = withApiErrors(async (req: Request) => {
  const limited = await limitOrNull("client-errors", 20, 60_000);
  if (limited) return limited;
  const origin = req.headers.get("origin");
  if (origin && origin !== new URL(req.url).origin) return apiError("forbidden", "Cross-origin error reports are not accepted.");
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MAX_BYTES) return apiError("payload_too_large", "Error report too large.");
  const text = await req.text();
  if (text.length > MAX_BYTES) return apiError("payload_too_large", "Error report too large.");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return apiError("bad_request", "Error report must be JSON.");
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) return apiError("bad_request", "Invalid error report.");
  await recordError({ source: "client", ...parsed.data, userAgent: req.headers.get("user-agent") });
  return new Response(null, { status: 204 });
});
