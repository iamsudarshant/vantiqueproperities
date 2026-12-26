"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import type { PinBadge } from "@/components/MapView";

/**
 * MapLibre (~1 MB of JavaScript) is loaded only on the client, and only once the map's box is about to scroll into
 * view (perf, spec §10): a visitor who never reaches the location section never downloads it. The placeholder fills
 * the parent box, so nothing shifts when the map arrives.
 */
const MapView = dynamic(() => import("@/components/MapView").then((m) => m.MapView), {
  ssr: false,
  loading: () => <MapPlaceholder text="Loading map…" />,
});

function MapPlaceholder({ text }: { text: string }) {
  return (
    <div className="grid h-full w-full place-items-center bg-[#e9e3d7]" role="status">
      <span className="rounded-md bg-surface px-3 py-1.5 text-sm text-ink-2 shadow-sm">{text}</span>
    </div>
  );
}

/**
 * Project-page map: the project as a highlighted pin with its developer badge, and the other projects in view as
 * faded pins (click one for its card). Every map view (basemaps incl. satellite, 3D, street-level links) is in "Views".
 * Props are unchanged (contract C9); the page renders it for team members only.
 */
export function ProjectMap({ id, name, lat, lng, badge }: { id: number; name: string; lat: number; lng: number; badge: PinBadge }) {
  const box = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = box.current;
    if (!el || visible) return;
    if (typeof IntersectionObserver === "undefined") {
      // Very old browsers: mount after the first paint instead of on scroll.
      const t = setTimeout(() => setVisible(true), 0);
      return () => clearTimeout(t);
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: "400px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visible]);

  return (
    <div ref={box} className="h-full w-full" data-project-map={visible ? "mounted" : "pending"}>
      {visible ? (
        <MapView
          marker={{ lat, lng, zoom: 15.5, badge, label: `${name}: project location` }}
          neighbours={{ excludeId: id }}
          useHash={false}
          showLayerControls={false}
          label={`Map around ${name}`}
        />
      ) : (
        <MapPlaceholder text={`Map around ${name}`} />
      )}
    </div>
  );
}
