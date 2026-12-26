import "server-only";
import { headers } from "next/headers";
import { noteSignal } from "./enforce";
import { logSecurityEvent, type SecurityEventInput } from "./events";
import { clientIpFromHeaders } from "./ip";
import { hasSessionMarker } from "./session";

export type RequestContext = { ip: string; ua: string | null; requestId: string | null; validatedSession: boolean };

/**
 * Request context for security events in server components, route handlers and server actions. `validatedSession`
 * is true when the proxy validated this request's session (signed marker), so callers can pass it to noteSignal().
 */
export async function requestContext(): Promise<RequestContext> {
  try {
    const h = await headers();
    return { ip: clientIpFromHeaders(h), ua: h.get("user-agent"), requestId: h.get("x-vp-request-id"), validatedSession: hasSessionMarker(h) };
  } catch {
    return { ip: "unknown", ua: null, requestId: null, validatedSession: false }; // outside a request (scripts)
  }
}

/** logSecurityEvent with the current request's IP, user-agent and request id filled in. Never throws. */
export async function logRequestEvent(e: Omit<SecurityEventInput, "ip" | "ua" | "requestId">): Promise<void> {
  try {
    const ctx = await requestContext();
    logSecurityEvent({ ...e, ip: ctx.ip, ua: ctx.ua, requestId: ctx.requestId });
  } catch {
    // never break the caller
  }
}

/** Logs a sign-in failure and feeds the per-IP risk score. Never throws. */
export async function noteAuthFailure(event: string, detail: Record<string, unknown> = {}, userId: number | null = null): Promise<void> {
  try {
    const ctx = await requestContext();
    logSecurityEvent({ category: "auth", severity: "low", event, userId, detail, ip: ctx.ip, ua: ctx.ua, requestId: ctx.requestId });
    noteSignal(ctx.ip, { kind: "auth_failure" }, { route: event, ua: ctx.ua, requestId: ctx.requestId, validatedSession: ctx.validatedSession });
  } catch {
    // never break sign-in
  }
}
