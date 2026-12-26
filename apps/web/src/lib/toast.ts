/**
 * Toast notifications (2026-12-27): `toast.success("Saved")`, `toast.error(...)`, `toast.info(...)` from any client
 * component; components/Toaster (root layout) shows them in a polite live region. No dependency, no context.
 */
import { useEffect, useRef } from "react";

export type ToastKind = "success" | "error" | "info";
export type ToastItem = { id: number; kind: ToastKind; message: string; duration: number };

type Listener = (items: ToastItem[]) => void;
let items: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l(items));

export function subscribeToasts(l: Listener): () => void {
  listeners.add(l);
  l(items);
  return () => listeners.delete(l);
}

export function dismissToast(id: number) {
  items = items.filter((t) => t.id !== id);
  emit();
}

function push(kind: ToastKind, message: string, duration = kind === "error" ? 7000 : 4000): number {
  const id = nextId++;
  // At most 4 on screen; a repeated message replaces the older copy.
  items = [...items.filter((t) => t.message !== message).slice(-3), { id, kind, message, duration }];
  emit();
  if (duration > 0 && typeof window !== "undefined") window.setTimeout(() => dismissToast(id), duration);
  return id;
}

export const toast = {
  success: (message: string, duration?: number) => push("success", message, duration),
  error: (message: string, duration?: number) => push("error", message, duration),
  info: (message: string, duration?: number) => push("info", message, duration),
};

/**
 * Toast once per server-action result (useActionState): success message when `ok`, the error when `error`.
 * Call from a client component: `useActionToast(state, "Enquiry sent")`.
 */
export function useActionToast(state: { ok?: boolean; error?: string; message?: string } | null | undefined, success: string) {
  const last = useRef(state);
  useEffect(() => {
    if (!state || state === last.current) return;
    last.current = state;
    if (state.ok) toast.success(state.message || success);
    else if (state.error) toast.error(state.error);
    else if (state.ok === false && state.message) toast.error(state.message);
  }, [state, success]);
}
