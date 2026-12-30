"use client";

import { useState } from "react";
import { CheckCircle, Copy, ShareNetwork, WhatsappLogo } from "@/components/icons";
import { btn } from "@/components/ui";

/** Plain share links (no third-party scripts or trackers) plus copy, and the phone's own share sheet where it exists. */
export function ShareRow({ url, title }: { url: string; title: string }) {
  const [copied, setCopied] = useState(false);
  const u = encodeURIComponent(url);
  const t = encodeURIComponent(title);
  const cls = btn({ variant: "secondary", size: "sm" });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      window.prompt("Copy this link", url);
    }
  };
  const share = async () => {
    if (navigator.share) await navigator.share({ url, title }).catch(() => {});
    else await copy();
  };
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Share this article">
      <a className={cls} href={`https://wa.me/?text=${t}%20${u}`} target="_blank" rel="noopener noreferrer"><WhatsappLogo size={16} aria-hidden />WhatsApp</a>
      <a className={cls} href={`https://www.linkedin.com/sharing/share-offsite/?url=${u}`} target="_blank" rel="noopener noreferrer">LinkedIn</a>
      <a className={cls} href={`https://x.com/intent/post?text=${t}&url=${u}`} target="_blank" rel="noopener noreferrer">X</a>
      <button type="button" className={cls} onClick={copy}>{copied ? <CheckCircle size={16} aria-hidden /> : <Copy size={16} aria-hidden />}{copied ? "Link copied" : "Copy link"}</button>
      <button type="button" className={`${cls} md:hidden`} onClick={share}><ShareNetwork size={16} aria-hidden />More</button>
      <span className="sr-only" aria-live="polite">{copied ? "Link copied" : ""}</span>
    </div>
  );
}
