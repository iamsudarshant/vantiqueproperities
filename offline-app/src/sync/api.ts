/** HTTP client for /api/offline/* (docs/OFFLINE_SYNC_API.md). */
import { apiUrl, deviceName } from "../core/url.ts";
import { retryAfterMs } from "./merge.ts";
import { markExpired, serverUrl, session, setSession, type Session, type User } from "./session.ts";

/** The server answered with an error status. `message` is the server's text for the user when it sent one. */
export class ApiError extends Error {
  status: number;
  code: string | null;
  retryAfter: number;
  body: Record<string, unknown> | null;
  constructor(status: number, message: string, code: string | null, retryAfter: number, body: Record<string, unknown> | null) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
    this.body = body;
  }
}
/** No answer: offline, wrong address, server down, CORS refused, or timed out. */
export class NetworkError extends Error {}

const DEFAULT_MSG: Record<number, string> = {
  400: "The server could not accept this.",
  401: "Your sign-in has expired. Sign in again.",
  403: "Your account is not allowed to do this.",
  404: "Not found on the server.",
  409: "Conflict on the server.",
  429: "Too many attempts. Wait a little and try again.",
};

type Opts = { method?: string; body?: unknown; raw?: Blob | ArrayBuffer; auth?: boolean; timeoutMs?: number; server?: string; headers?: Record<string, string> };

export async function call<T>(path: string, o: Opts = {}): Promise<T> {
  const server = o.server ?? serverUrl();
  if (!server) throw new NetworkError("Set the server address in Settings first.");
  const headers: Record<string, string> = { Accept: "application/json", ...o.headers };
  if (o.auth !== false) {
    const s = session();
    if (!s) throw new ApiError(401, "Sign in to sync.", null, 0, null);
    headers.Authorization = `Bearer ${s.token}`;
  }
  let body: BodyInit | undefined;
  if (o.raw) {
    body = o.raw;
    headers["Content-Type"] = "application/octet-stream";
  } else if (o.body !== undefined) {
    body = JSON.stringify(o.body);
    headers["Content-Type"] = "application/json";
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), o.timeoutMs ?? 30_000);
  let res: Response;
  try {
    res = await fetch(apiUrl(server, path), { method: o.method ?? "GET", headers, body, signal: ctl.signal, credentials: "omit", cache: "no-store" });
  } catch (e) {
    throw new NetworkError(ctl.signal.aborted ? "The server took too long to answer." : "Can't reach the server. Check the address and your connection.", { cause: e });
  } finally {
    clearTimeout(timer);
  }
  let json: Record<string, unknown> | null = null;
  const text = await res.text().catch(() => "");
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }
  }
  if (!res.ok) {
    const msg = typeof json?.error === "string" && json.error ? json.error : (DEFAULT_MSG[res.status] ?? `Server error (${res.status}).`);
    const err = new ApiError(res.status, msg, typeof json?.code === "string" ? json.code : null, res.status === 429 ? retryAfterMs(res.headers.get("Retry-After")) : 0, json);
    // Any 401 on an authenticated call: the token is gone (expired or revoked). Keep the queue, ask to sign in again.
    if (res.status === 401 && o.auth !== false) markExpired();
    throw err;
  }
  if (json == null) throw new NetworkError("The server sent an answer the app can't read. Is this the right address?");
  return json as T;
}

export type Ping = { ok: boolean; app: string; api: number; time: string };
/** GET /ping on a given address (Settings → Test connection). */
export async function ping(server: string): Promise<Ping> {
  const p = await call<Ping>("/api/offline/ping", { auth: false, server, timeoutMs: 10_000 });
  if (!p.ok || p.app !== "vantique-properties") throw new NetworkError("That address answered, but it is not the Vantique server.");
  if (p.api !== 1) throw new NetworkError(`The server speaks sync API version ${p.api}; this app needs version 1. Update the app.`);
  return p;
}

/** User-facing text for a sign-in failure. */
export function signInError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 403 && e.code === "mpin_change_required") return "Set your own MPIN on the website first. Your account still has a temporary MPIN: sign in on the website, choose your own MPIN, then come back here.";
    if (e.status === 429) return `${e.message} (Try again in about ${Math.ceil(e.retryAfter / 60_000)} min.)`;
    return e.message;
  }
  if (e instanceof NetworkError) return `${e.message} Signing in needs a connection to the server.`;
  return "Sign-in failed. Try again.";
}

/** POST /login; stores the session on success. */
export async function login(identifier: string, mpin: string): Promise<Session> {
  const r = await call<{ token: string; expiresAt?: string; user: User }>("/api/offline/login", {
    method: "POST", auth: false, body: { identifier: identifier.trim(), mpin, deviceName: deviceName(navigator.userAgent) },
  });
  if (!r || typeof r.token !== "string" || !r.user || !Number.isInteger(r.user.id)) throw new NetworkError("The server's sign-in answer was incomplete.");
  const s: Session = { token: r.token, expiresAt: r.expiresAt ?? null, user: r.user, signedInAt: new Date().toISOString() };
  setSession(s, identifier.trim());
  return s;
}

/** POST /logout (best effort; the local sign-out happens anyway). */
export async function logout(): Promise<void> {
  await call("/api/offline/logout", { method: "POST", body: {}, timeoutMs: 8000 });
}
