"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Check, LinkIcon, Printer, X } from "@/components/icons";
import { btn } from "@/components/ui";
import { compareStore, useCompare } from "@/lib/compare-store";
import { toast } from "@/lib/toast";

/** Keeps the URL (shareable) and the per-browser tray in sync, and offers copy-link / print. */
export function CompareActions() {
  const items = useCompare();
  const sp = useSearchParams();
  const router = useRouter();
  const [copied, setCopied] = useState<"ok" | "fail" | null>(null);
  const urlSlugs = (sp.get("p") ?? "").split(",").filter(Boolean);
  const traySlugs = items.map((i) => i.slug);

  // If the page was opened without ?p= but the tray has items, show the tray.
  useEffect(() => {
    if (urlSlugs.length === 0 && traySlugs.length >= 2) router.replace(`/compare?p=${traySlugs.join(",")}`);
  }, [urlSlugs.length, traySlugs, router]);

  return (
    <div className="flex flex-wrap items-center gap-2 print:hidden">
      <button
        type="button"
        onClick={async () => {
          let ok = false;
          try {
            await navigator.clipboard.writeText(window.location.href);
            ok = true;
          } catch {
            ok = false;
          }
          setCopied(ok ? "ok" : "fail");
          if (ok) toast.success("Link copied to the clipboard.");
          else toast.error("Could not copy the link; copy it from the address bar.");
          setTimeout(() => setCopied(null), 2000);
        }}
        className={btn({ variant: "secondary" })}
      >
        {copied === "ok" ? <Check size={20} className="text-verified" aria-hidden /> : <LinkIcon size={20} aria-hidden />}
        {copied === "ok" ? "Link copied" : copied === "fail" ? "Copy failed" : "Copy link"}
      </button>
      <button type="button" onClick={() => window.print()} className={btn({ variant: "secondary" })}>
        <Printer size={20} aria-hidden />
        Print / PDF
      </button>
      {traySlugs.length > 0 && (
        <button
          type="button"
          onClick={() => {
            compareStore.clear();
            router.replace("/compare");
          }}
          className={btn({ variant: "ghost" })}
        >
          <X size={20} aria-hidden />
          Clear
        </button>
      )}
      <span role="status" className="sr-only">
        {copied === "ok" ? "Link copied to the clipboard" : copied === "fail" ? "Could not copy the link; copy it from the address bar" : ""}
      </span>
    </div>
  );
}
