/**
 * Server address and sign-in session, kept in localStorage (small, needed before IndexedDB opens).
 * The token is the server's offline-device token (Bearer); the MPIN is never stored.
 */
import { normalizeServerUrl } from "../core/url.ts";

export type User = { id: number; name: string; role: string; email: string | null; phone: string | null };
export type Session = { token: string; expiresAt: string | null; user: User; signedInAt: string };

const K = {
  server: "vqo.server",
  session: "vqo.session",
  lastUser: "vqo.lastUser", // { identifier, user } of the last sign-in, to prefill and to know who owns the queue
  expired: "vqo.session.expired", // set when the server answered 401: ask to sign in again
} as const;

function read<T>(k: string): T | null {
  try {
    const v = localStorage.getItem(k);
    return v == null ? null : (JSON.parse(v) as T);
  } catch {
    return null;
  }
}
const write = (k: string, v: unknown) => localStorage.setItem(k, JSON.stringify(v));

const listeners = new Set<() => void>();
export function onSessionChange(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}
const emit = () => listeners.forEach((f) => f());

/** The build-time default (VITE_DEFAULT_SERVER_URL), if valid. */
export function defaultServerUrl(): string {
  const d = normalizeServerUrl(import.meta.env.VITE_DEFAULT_SERVER_URL ?? "");
  return d.ok ? d.url : "";
}

/** The saved server address, else the build default, else "". */
export function serverUrl(): string {
  const s = read<string>(K.server);
  return typeof s === "string" && s ? s : defaultServerUrl();
}
export function hasSavedServer(): boolean {
  return !!read<string>(K.server);
}
export function setServerUrl(url: string) {
  write(K.server, url);
  emit();
}

export function session(): Session | null {
  const s = read<Session>(K.session);
  return s && typeof s.token === "string" && s.user && Number.isInteger(s.user.id) ? s : null;
}
export function setSession(s: Session, identifier: string) {
  write(K.session, s);
  write(K.lastUser, { identifier, user: s.user });
  localStorage.removeItem(K.expired);
  emit();
}
/** Signs out locally: drops the token. The queue (IndexedDB) is kept. */
export function clearSession() {
  localStorage.removeItem(K.session);
  localStorage.removeItem(K.expired);
  emit();
}
/** The server rejected the token (401): drop it, remember to ask for a new sign-in. */
export function markExpired() {
  localStorage.removeItem(K.session);
  write(K.expired, true);
  emit();
}
export const sessionExpired = () => read<boolean>(K.expired) === true;
export function lastUser(): { identifier: string; user: User } | null {
  return read<{ identifier: string; user: User }>(K.lastUser);
}
/** The user id whose queued changes this device should send (the signed-in user, else the last one). */
export function queueOwnerId(): number | null {
  return session()?.user.id ?? lastUser()?.user.id ?? null;
}
