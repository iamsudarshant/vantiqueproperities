"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { BookmarkSimple, Heart, Trash } from "@/components/icons";
import { btn, EmptyState } from "@/components/ui";
import { removeSearch, SAVED_EVENT, savedProjects, savedSearches, toggleProject, type SavedProject, type SavedSearch } from "@/lib/local-saved";

export function SavedList() {
  const [projects, setProjects] = useState<SavedProject[]>([]);
  const [searches, setSearches] = useState<SavedSearch[]>([]);
  useEffect(() => {
    const sync = () => {
      setProjects(savedProjects());
      setSearches(savedSearches());
    };
    sync();
    window.addEventListener(SAVED_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(SAVED_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return (
    <div className="mt-6 space-y-8" data-saved>
      <section aria-labelledby="saved-projects-h">
        <h2 id="saved-projects-h" className="text-lg font-semibold text-ink">Projects</h2>
        {projects.length === 0 ? (
          <EmptyState icon={Heart} title="No saved projects yet">Tap “Save” on a project page to keep it here.</EmptyState>
        ) : (
          <ul className="mt-3 divide-y divide-line rounded-lg border border-line bg-surface">
            {projects.map((p) => (
              <li key={p.slug} className="flex items-center justify-between gap-3 px-4 py-3">
                <Link href={`/projects/${p.slug}`} className="min-w-0 font-medium text-accent underline underline-offset-2 hover:text-ink wrap-anywhere">{p.name}</Link>
                <button type="button" className={btn({ variant: "ghost", size: "sm" })} onClick={() => toggleProject(p.slug, p.name)}>
                  <Trash size={16} aria-hidden /> Remove<span className="sr-only"> {p.name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="saved-searches-h">
        <h2 id="saved-searches-h" className="text-lg font-semibold text-ink">Searches</h2>
        {searches.length === 0 ? (
          <EmptyState icon={BookmarkSimple} title="No saved searches yet">On the map, set your filters and tap “Save search”.</EmptyState>
        ) : (
          <ul className="mt-3 divide-y divide-line rounded-lg border border-line bg-surface">
            {searches.map((s) => (
              <li key={s.qs} className="flex items-center justify-between gap-3 px-4 py-3">
                <Link href={`/?${s.qs}`} className="min-w-0 font-medium text-accent underline underline-offset-2 hover:text-ink wrap-anywhere">{s.name}</Link>
                <button type="button" className={btn({ variant: "ghost", size: "sm" })} onClick={() => removeSearch(s.qs)}>
                  <Trash size={16} aria-hidden /> Remove<span className="sr-only"> {s.name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <p className="rounded-lg border border-line bg-surface-2 p-4 text-sm text-ink-2">
        Want help choosing? <Link href="/consultation" className="font-medium text-accent underline underline-offset-2">Request a free consultation</Link> and our team will call you.
      </p>
    </div>
  );
}
