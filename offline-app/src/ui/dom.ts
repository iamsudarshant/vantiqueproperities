/** Small DOM helpers: escaping, dialogs (native <dialog>, focus managed), toasts, money inputs. */
import { formatRupeeInput, inrShort, parseRupees } from "../core/format.ts";

export const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
export const attr = esc;

let uid = 0;
export const nextId = (p = "f") => `${p}-${++uid}`;

/* ---------- toasts (announced politely) ---------- */

export function toast(msg: string, kind: "ok" | "warn" | "err" = "ok") {
  let box = document.getElementById("toasts");
  if (!box) {
    box = document.createElement("div");
    box.id = "toasts";
    box.className = "toasts";
    box.setAttribute("role", "status");
    box.setAttribute("aria-live", "polite");
    document.body.appendChild(box);
  }
  const t = document.createElement("div");
  t.className = `toast ${kind}`;
  t.textContent = msg;
  box.appendChild(t);
  setTimeout(() => t.remove(), kind === "err" ? 7000 : 4000);
}

/* ---------- dialogs ---------- */

type DialogOpts = {
  title: string;
  body: string;
  /** Primary button text; omit for an information dialog with only "Close". */
  submit?: string;
  cancel?: string;
  danger?: boolean;
  wide?: boolean;
  /** Return an error message to keep the dialog open, or nothing to close it. */
  onSubmit?: (form: HTMLFormElement, dlg: HTMLDialogElement) => Promise<string | void | null> | string | void | null;
  onOpen?: (dlg: HTMLDialogElement) => void;
  onClose?: () => void;
};

const stack: { dlg: HTMLDialogElement; close: (viaHistory: boolean) => void }[] = [];
let ignorePops = 0;

/** Call first in the app's popstate handler: closes the top dialog on Android back. True when it handled the event. */
export function handleBack(): boolean {
  if (ignorePops > 0) {
    ignorePops--;
    return true;
  }
  const top = stack[stack.length - 1];
  if (top) {
    top.close(true);
    return true;
  }
  return false;
}
export const dialogOpen = () => stack.length > 0;

export function openDialog(o: DialogOpts): HTMLDialogElement {
  const opener = document.activeElement as HTMLElement | null;
  const dlg = document.createElement("dialog");
  const titleId = nextId("dlg-title");
  dlg.className = `dlg${o.wide ? " wide" : ""}`;
  dlg.setAttribute("aria-labelledby", titleId);
  dlg.innerHTML = `<form class="dlg-form" novalidate>
      <header class="dlg-head"><h2 id="${titleId}">${esc(o.title)}</h2>
        <button type="button" class="icon-btn dlg-x" aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button></header>
      <div class="dlg-body">${o.body}</div>
      <p class="dlg-err" role="alert"></p>
      <footer class="dlg-foot">
        <button type="button" class="btn ghost dlg-cancel">${esc(o.cancel ?? (o.submit ? "Cancel" : "Close"))}</button>
        ${o.submit ? `<button type="submit" class="btn ${o.danger ? "danger" : "primary"} dlg-ok">${esc(o.submit)}</button>` : ""}
      </footer>
    </form>`;
  document.body.appendChild(dlg);
  const form = dlg.querySelector("form")!;
  const err = dlg.querySelector<HTMLElement>(".dlg-err")!;
  let closed = false;
  const close = (viaHistory: boolean) => {
    if (closed) return;
    closed = true;
    const i = stack.findIndex((s) => s.dlg === dlg);
    if (i >= 0) stack.splice(i, 1);
    dlg.close();
    dlg.remove();
    if (!viaHistory && (history.state as { modal?: boolean } | null)?.modal) {
      ignorePops++;
      history.back();
    }
    o.onClose?.();
    if (opener?.isConnected) opener.focus();
  };
  stack.push({ dlg, close });
  history.pushState({ ...(history.state ?? {}), modal: true }, "");
  dlg.addEventListener("cancel", (e) => { e.preventDefault(); close(false); });
  dlg.querySelector(".dlg-x")!.addEventListener("click", () => close(false));
  dlg.querySelector(".dlg-cancel")!.addEventListener("click", () => close(false));
  let busy = false;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy || !o.onSubmit) return;
    busy = true;
    const ok = dlg.querySelector<HTMLButtonElement>(".dlg-ok");
    if (ok) ok.disabled = true;
    err.textContent = "";
    try {
      const r = await o.onSubmit(form, dlg);
      if (typeof r === "string" && r) {
        err.textContent = r;
        return;
      }
      close(false);
    } catch (ex) {
      err.textContent = (ex as Error).message || "Something went wrong.";
    } finally {
      busy = false;
      if (ok) ok.disabled = false;
    }
  });
  dlg.showModal();
  o.onOpen?.(dlg);
  const first = dlg.querySelector<HTMLElement>("[autofocus]") ?? dlg.querySelector<HTMLElement>(".dlg-body input:not([type=hidden]):not([disabled]), .dlg-body select, .dlg-body textarea, .dlg-body button");
  (first ?? dlg.querySelector<HTMLElement>(".dlg-x"))?.focus();
  return dlg;
}

/** Shows an error under the dialog form and focuses the field named `field`, if any. */
export function fieldError(dlg: HTMLElement, msg: string, field?: string): string {
  if (field) {
    const el = dlg.querySelector<HTMLElement>(`[name="${field}"]`);
    el?.setAttribute("aria-invalid", "true");
    el?.focus();
  }
  return msg;
}

export function confirmDialog(title: string, text: string, ok: string, danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    let yes = false;
    openDialog({
      title, body: `<p>${esc(text)}</p>`, submit: ok, danger,
      onSubmit: () => { yes = true; },
      onClose: () => resolve(yes),
    });
  });
}

/* ---------- form fields ---------- */

export function field(label: string, control: string, id: string, hint = ""): string {
  return `<div class="field"><label for="${id}">${esc(label)}</label>${control}${hint ? `<p class="hint" id="${id}-hint">${hint}</p>` : ""}</div>`;
}
export function options(list: readonly { code: string; label: string }[] | readonly string[], selected: string | null | undefined, label?: (v: string) => string): string {
  return list
    .map((x) => {
      const code = typeof x === "string" ? x : x.code;
      const text = typeof x === "string" ? (label ? label(x) : x) : x.label;
      return `<option value="${esc(code)}"${code === (selected ?? "") ? " selected" : ""}>${esc(text)}</option>`;
    })
    .join("");
}

/** Rupee input: digits are grouped the Indian way while typing (1,10,00,000) and a short form is shown (₹1.1 Cr). */
export function bindMoney(input: HTMLInputElement, hint: HTMLElement | null) {
  const show = () => {
    const p = parseRupees(input.value);
    if (hint) hint.textContent = p.ok && p.value ? inrShort(p.value) : "Whole rupees";
  };
  input.addEventListener("input", () => {
    const digitsBefore = input.value.slice(0, input.selectionStart ?? input.value.length).replace(/\D/g, "").length;
    input.value = formatRupeeInput(input.value);
    let pos = 0, seen = 0;
    while (pos < input.value.length && seen < digitsBefore) {
      if (/\d/.test(input.value[pos])) seen++;
      pos++;
    }
    try { input.setSelectionRange(pos, pos); } catch { /* not focused */ }
    show();
  });
  input.value = formatRupeeInput(input.value);
  show();
}
