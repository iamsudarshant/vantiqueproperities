"use client";

import { useEffect, useState } from "react";
import { Heart } from "@/components/icons";
import { btn } from "@/components/ui";
import { isProjectSaved, SAVED_EVENT, toggleProject } from "@/lib/local-saved";

/**
 * Toggle button: accessible name "Save" / "Saved", state in aria-pressed, filled heart when saved.
 * Saved on this device (localStorage): buyers have no accounts (owner decision 2026-12-16). See /saved.
 */
export function SaveButton({ slug, name }: { slug: string; name: string }) {
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    const sync = () => setSaved(isProjectSaved(slug));
    sync();
    window.addEventListener(SAVED_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(SAVED_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, [slug]);
  return (
    <button
      type="button"
      aria-pressed={saved}
      title={saved ? "Remove from projects saved on this device" : "Save on this device"}
      onClick={() => setSaved(toggleProject(slug, name))}
      className={btn({ variant: saved ? "danger" : "secondary" })}
    >
      <Heart size={20} weight={saved ? "fill" : "regular"} aria-hidden />
      {saved ? "Saved" : "Save"}
    </button>
  );
}
