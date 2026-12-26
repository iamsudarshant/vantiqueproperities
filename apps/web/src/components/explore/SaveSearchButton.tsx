"use client";

import { useState } from "react";
import { BookmarkSimple } from "@/components/icons";
import { btn } from "@/components/ui";
import { addSearch } from "@/lib/local-saved";
import { toast } from "@/lib/toast";

/** Saves the current filters on this device (localStorage; no account needed). Listed on /saved. */
export function SaveSearchButton({ queryString }: { queryString: string }) {
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <button
        type="button"
        onClick={() => {
          const name = window.prompt("Name this search", "My search");
          if (!name) return;
          addSearch(name, queryString);
          setMsg("Saved on this device. See “Saved” in the menu.");
          toast.success(`Search “${name}” saved on this device.`);
        }}
        className={btn({ variant: "secondary", size: "sm" })}
      >
        <BookmarkSimple size={16} aria-hidden />
        Save search
      </button>
      <span role="status" className="text-xs text-ink-2">{msg}</span>
    </span>
  );
}
