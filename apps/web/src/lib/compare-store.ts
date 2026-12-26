"use client";

import { useSyncExternalStore } from "react";
import { toast } from "./toast";

/** Compare tray (max 4 projects), stored per browser. Items are {slug, name}. */
export const COMPARE_MAX = 4;
export type CompareItem = { slug: string; name: string };

const KEY = "vp.compare.v1";
const listeners = new Set<() => void>();
let cache: CompareItem[] | null = null;
const EMPTY: CompareItem[] = [];

function read(): CompareItem[] {
  if (cache) return cache;
  try {
    const raw = window.localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as CompareItem[]) : [];
    cache = Array.isArray(parsed) ? parsed.filter((x) => typeof x?.slug === "string").slice(0, COMPARE_MAX) : [];
  } catch {
    cache = [];
  }
  return cache;
}

function write(items: CompareItem[]) {
  cache = items.slice(0, COMPARE_MAX);
  try {
    window.localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    // storage unavailable (private mode etc.) — keep in memory only
  }
  listeners.forEach((l) => l());
}

export const compareStore = {
  toggle(item: CompareItem): { ok: boolean; reason?: string } {
    const items = read();
    if (items.some((i) => i.slug === item.slug)) {
      write(items.filter((i) => i.slug !== item.slug));
      toast.info(`Removed ${item.name} from compare.`);
      return { ok: true };
    }
    if (items.length >= COMPARE_MAX) {
      toast.error(`You can compare up to ${COMPARE_MAX} projects.`);
      return { ok: false, reason: `You can compare up to ${COMPARE_MAX} projects.` };
    }
    write([...items, item]);
    toast.success(`Added ${item.name} to compare (${items.length + 1} of ${COMPARE_MAX}).`);
    return { ok: true };
  },
  remove(slug: string) {
    write(read().filter((i) => i.slug !== slug));
  },
  clear() {
    write([]);
  },
};

export function useCompare(): CompareItem[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      const onStorage = (e: StorageEvent) => {
        if (e.key === KEY) {
          cache = null;
          cb();
        }
      };
      window.addEventListener("storage", onStorage);
      return () => {
        listeners.delete(cb);
        window.removeEventListener("storage", onStorage);
      };
    },
    read,
    () => EMPTY,
  );
}
