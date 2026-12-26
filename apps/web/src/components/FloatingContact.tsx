"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Phone, WhatsappLogo, X } from "@/components/icons";
import { useCompare } from "@/lib/compare-store";

/**
 * Floating WhatsApp and call buttons on every public page (owner request 2026-12-26). The WhatsApp button shows a
 * rotating message next to it and bounces when the message changes; the visitor can close the message for the visit.
 * Numbers: NEXT_PUBLIC_WHATSAPP_NUMBER / NEXT_PUBLIC_CALL_NUMBER (international format), default the sales line.
 */
const DEFAULT_NUMBER = "+918898106409";
const WHATSAPP = process.env.NEXT_PUBLIC_WHATSAPP_NUMBER || DEFAULT_NUMBER;
const CALL = process.env.NEXT_PUBLIC_CALL_NUMBER || WHATSAPP;
const WA_TEXT = "Hi, I'd like to know more about a project on Vantique Properties.";

export const WHATSAPP_MESSAGES = [
  "Need help? Chat with us on WhatsApp",
  "Get instant assistance on WhatsApp",
  "Have questions? We are here to help!",
  "Talk to a property expert",
  "Looking for property? Let us help you",
] as const;

const ROTATE_MS = 5000;
const FIRST_DELAY_MS = 2500;
const DISMISS_KEY = "vp-wa-bubble-closed";
/** Staff and sign-in pages have no floating contact buttons. */
const HIDDEN_PREFIXES = ["/admin", "/field", "/login", "/account"];

export function FloatingContact() {
  const pathname = usePathname() ?? "/";
  const raised = useCompare().length > 0;
  const [index, setIndex] = useState(0);
  const [visible, setVisible] = useState(false);
  const [bounce, setBounce] = useState(false);
  const [closed, setClosed] = useState(true);

  useEffect(() => {
    let rotate: ReturnType<typeof setInterval> | null = null;
    const show = setTimeout(() => {
      let dismissed = false;
      try {
        dismissed = sessionStorage.getItem(DISMISS_KEY) === "1";
      } catch {
        // storage blocked: show the messages
      }
      if (dismissed) return;
      setClosed(false);
      setVisible(true);
      setBounce(true);
      rotate = setInterval(() => {
        setIndex((i) => (i + 1) % WHATSAPP_MESSAGES.length);
        setBounce(true);
      }, ROTATE_MS);
    }, FIRST_DELAY_MS);
    return () => {
      clearTimeout(show);
      if (rotate) clearInterval(rotate);
    };
  }, []);

  useEffect(() => {
    if (!bounce) return;
    const t = setTimeout(() => setBounce(false), 1200);
    return () => clearTimeout(t);
  }, [bounce, index]);

  if (HIDDEN_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return null;

  const close = () => {
    setClosed(true);
    try {
      sessionStorage.setItem(DISMISS_KEY, "1");
    } catch {
      // not remembered, closes for this page only
    }
  };
  const showBubble = visible && !closed;

  return (
    <div className={`fixed right-4 z-40 flex flex-col items-end gap-3 print:hidden ${raised ? "bottom-[84px] xl:bottom-[88px]" : "bottom-5 xl:bottom-6"}`}>
      <a
        href={`tel:${CALL.replace(/[^\d+]/g, "")}`}
        aria-label={`Call us on ${formatIndian(CALL)}`}
        title={`Call ${formatIndian(CALL)}`}
        className="tap grid h-12 w-12 place-items-center rounded-full bg-ink text-surface shadow-lg transition-colors duration-150 hover:bg-ink/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <Phone size={22} weight="fill" aria-hidden />
      </a>
      <div className="relative flex items-center">
        {showBubble && (
          <div
            role="status"
            aria-live="polite"
            className="whatsapp-bubble absolute right-[60px] flex w-max max-w-[min(15rem,calc(100vw-6rem))] items-center gap-1 rounded-lg border border-line bg-surface py-2 pl-3 pr-1 text-sm text-ink shadow-lg"
          >
            <a key={index} href={waHref()} target="_blank" rel="noopener" className="whatsapp-message min-w-0 hover:underline">
              {WHATSAPP_MESSAGES[index]}
            </a>
            <button type="button" onClick={close} aria-label="Close message" className="grid h-6 w-6 shrink-0 place-items-center rounded text-ink-3 hover:bg-surface-2 hover:text-ink">
              <X size={14} aria-hidden />
            </button>
          </div>
        )}
        <a
          href={waHref()}
          target="_blank"
          rel="noopener"
          aria-label="Chat with us on WhatsApp"
          className={`whatsapp-floating tap grid h-12 w-12 place-items-center rounded-full bg-[#25d366] text-white shadow-lg transition-colors duration-150 hover:bg-[#1ebe5b] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${bounce ? "whatsapp-bounce-active" : ""}`}
        >
          <WhatsappLogo size={26} weight="fill" aria-hidden />
        </a>
      </div>
    </div>
  );
}

function waHref() {
  return `https://wa.me/${WHATSAPP.replace(/\D/g, "")}?text=${encodeURIComponent(WA_TEXT)}`;
}

/** "+918898106409" → "+91 88981 06409". */
function formatIndian(n: string) {
  const d = n.replace(/\D/g, "");
  return d.length === 12 && d.startsWith("91") ? `+91 ${d.slice(2, 7)} ${d.slice(7)}` : n;
}
