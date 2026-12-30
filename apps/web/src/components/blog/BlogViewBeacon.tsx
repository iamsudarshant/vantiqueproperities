"use client";

import { useEffect } from "react";

const sent = new Map<number, number>();

/** Counts one view of a blog post once it is really shown in a tab (see api/track/blog-view; nothing personal is sent). */
export function BlogViewBeacon({ postId }: { postId: number }) {
  useEffect(() => {
    const send = () => {
      if (Date.now() - (sent.get(postId) ?? 0) < 5_000) return;
      sent.set(postId, Date.now());
      const data = new URLSearchParams({ p: String(postId) });
      if (navigator.sendBeacon?.("/api/track/blog-view", data)) return;
      fetch("/api/track/blog-view", { method: "POST", body: data, keepalive: true }).catch(() => {});
    };
    const doc = document as Document & { prerendering?: boolean };
    if (!doc.prerendering) return send();
    document.addEventListener("prerenderingchange", send, { once: true });
    return () => document.removeEventListener("prerenderingchange", send);
  }, [postId]);
  return null;
}
