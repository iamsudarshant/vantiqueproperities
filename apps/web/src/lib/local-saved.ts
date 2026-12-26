/**
 * Saved projects and searches kept ON THE VISITOR'S DEVICE (localStorage). Buyers have no accounts (owner decision
 * 2026-12-16), so nothing is sent to the server. Browser-only; every function is safe to call during SSR (no-op).
 */
export type SavedProject = { slug: string; name: string; savedAt: string };
export type SavedSearch = { name: string; qs: string; savedAt: string };

const P_KEY = "vp_saved_projects_v1";
const S_KEY = "vp_saved_searches_v1";
const MAX = 200;
export const SAVED_EVENT = "vp-saved-changed";

function read<T>(key: string): T[] {
  if (typeof window === "undefined") return [];
  try {
    const v = JSON.parse(window.localStorage.getItem(key) ?? "[]");
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

function write<T>(key: string, list: T[]): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(list.slice(0, MAX)));
    window.dispatchEvent(new Event(SAVED_EVENT));
  } catch {
    // Storage full or disabled (private mode): saving silently does nothing.
  }
}

export const savedProjects = () => read<SavedProject>(P_KEY).filter((p) => p && /^[a-z0-9-]{1,220}$/.test(p.slug));
export const isProjectSaved = (slug: string) => savedProjects().some((p) => p.slug === slug);

/** Adds or removes a project; returns the new saved state. */
export function toggleProject(slug: string, name: string): boolean {
  const list = savedProjects();
  if (list.some((p) => p.slug === slug)) {
    write(P_KEY, list.filter((p) => p.slug !== slug));
    return false;
  }
  write(P_KEY, [{ slug, name: name.slice(0, 200), savedAt: new Date().toISOString() }, ...list]);
  return true;
}

export const savedSearches = () => read<SavedSearch>(S_KEY).filter((s) => s && typeof s.qs === "string");

export function addSearch(name: string, qs: string): void {
  const list = savedSearches().filter((s) => s.qs !== qs);
  write(S_KEY, [{ name: name.slice(0, 80), qs: qs.slice(0, 2000), savedAt: new Date().toISOString() }, ...list]);
}

export function removeSearch(qs: string): void {
  write(S_KEY, savedSearches().filter((s) => s.qs !== qs));
}
