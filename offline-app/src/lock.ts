/**
 * App lock (6-digit PIN) and build expiry. Runs before any project data is fetched.
 *
 * Storage: localStorage (the app has no Capacitor Preferences plugin). Only a salted PBKDF2-SHA-256 hash of the PIN
 * is stored, never the PIN itself.
 */
import {
  PIN_LENGTH, checkNewPin, daysLeft, effectiveNow, expiresAt, formatWait, hashPin, isExpired, isPinRecord,
  lockoutMs, needsRelock, remainingLockMs, verifyPin, type PinRecord,
} from "./lock-core.ts";
import { verifyMasterPin } from "./master-pin.ts";

const BUILD_TIME = Date.parse(__BUILD_TIME__);
const EXPIRY_DAYS = __EXPIRY_DAYS__;

const K = {
  pin: "vqo.lock.pin",
  fails: "vqo.lock.fails", // { n: consecutive wrong PINs, until: epoch ms }
  seen: "vqo.clock.seen", // latest time ever seen (expiry high-water mark)
} as const;

type Fails = { n: number; until: number };

function read<T>(key: string): T | null {
  try {
    const v = localStorage.getItem(key);
    return v == null ? null : (JSON.parse(v) as T);
  } catch {
    return null;
  }
}
const write = (key: string, v: unknown) => localStorage.setItem(key, JSON.stringify(v));

function storedPin(): PinRecord | null {
  const r = read<unknown>(K.pin);
  return isPinRecord(r) ? r : null;
}
function fails(): Fails {
  const f = read<Fails>(K.fails);
  return f && Number.isFinite(f.n) && Number.isFinite(f.until) ? f : { n: 0, until: 0 };
}

/** Device time, but never earlier than the latest time this install has seen (so a wound-back clock can't revive an expired copy). */
function now(): number {
  const t = effectiveNow(Date.now(), read<number>(K.seen));
  write(K.seen, t);
  return t;
}

/** Master-PIN reset: clears only the local app PIN and the wrong-PIN counter. Sign-in, queue and data are kept. */
function resetPin() {
  localStorage.removeItem(K.pin);
  write(K.fails, { n: 0, until: 0 } satisfies Fails);
}

const day = (t: number) => new Date(t).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

/* ---------- UI ---------- */

const appEl = () => document.getElementById("app")!;
let root: HTMLElement | null = null;
let ticker: ReturnType<typeof setInterval> | undefined;

/** Full-screen lock-style screen (also used for server address and sign-in). Blocks the app behind it. */
export function lockScreen(inner: string): HTMLElement {
  return shell(inner);
}
/** Hides a lockScreen() opened by the app (not the PIN lock itself). */
export function hideLockScreen() {
  hideLock();
}

function shell(inner: string): HTMLElement {
  clearInterval(ticker);
  // Modal <dialog>s live in the top layer, above this overlay: close them (their "cancel" handler cleans up).
  document.querySelectorAll("dialog[open]").forEach((d) => d.dispatchEvent(new Event("cancel", { cancelable: true })));
  if (!root) {
    root = document.createElement("div");
    root.id = "lock";
    root.className = "lock";
    document.body.appendChild(root);
  }
  root.innerHTML = `<div class="lock-card">
      <div class="lock-brand"><span class="logo" aria-hidden="true">V</span><span class="brand-name">Vantique Properties</span><span class="team-badge">Team only</span></div>
      ${inner}
    </div>`;
  root.hidden = false;
  const app = appEl();
  app.inert = true;
  app.setAttribute("aria-hidden", "true");
  return root;
}

function hideLock() {
  clearInterval(ticker);
  if (root) {
    root.hidden = true;
    root.innerHTML = "";
  }
  const app = appEl();
  app.hidden = false;
  app.inert = false;
  app.removeAttribute("aria-hidden");
}

function showExpired() {
  const exp = expiresAt(BUILD_TIME, EXPIRY_DAYS);
  shell(`<h1 class="lock-title">This copy has expired</h1>
    <p class="lock-text">Ask the office for the latest app.</p>
    <p class="lock-text muted small">This copy was built on ${day(BUILD_TIME)} and stopped opening on ${day(exp)}. Older copies stop working so project data stays current and a lost phone's copy goes stale.</p>`);
}

/** PIN form. `onPin` returns an error message to show, or null when the form has been replaced. */
function pinForm(opts: { title: string; text: string; label: string; submit: string; forgot: boolean; cancel?: () => void; onPin: (pin: string) => Promise<string | null> }) {
  const el = shell(`<h1 class="lock-title">${opts.title}</h1>
    <p class="lock-text">${opts.text}</p>
    <form class="lock-form" novalidate>
      <label class="lock-label" for="lock-pin">${opts.label}</label>
      <input id="lock-pin" class="lock-input" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="${PIN_LENGTH}"
        autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="done" aria-describedby="lock-msg" />
      <p id="lock-msg" class="lock-msg" aria-live="assertive"></p>
      <p id="lock-wait" class="lock-wait"></p>
      <button class="lock-btn" type="submit">${opts.submit}</button>
    </form>
    ${opts.forgot ? `<button class="lock-link" type="button" id="lock-forgot">Forgot PIN?</button>` : ""}
    ${opts.cancel ? `<button class="lock-link" type="button" id="lock-cancel">Cancel</button>` : ""}`);
  const form = el.querySelector("form")!;
  const input = el.querySelector<HTMLInputElement>("#lock-pin")!;
  const msg = el.querySelector<HTMLElement>("#lock-msg")!;
  const btn = el.querySelector<HTMLButtonElement>(".lock-btn")!;
  let busy = false;
  const go = async () => {
    if (busy || input.disabled) return;
    busy = true;
    btn.disabled = true;
    const pin = input.value;
    const err = await opts.onPin(pin).finally(() => { busy = false; btn.disabled = false; });
    if (err != null && input.isConnected) {
      msg.textContent = err;
      input.value = "";
      if (!input.disabled) input.focus();
    }
  };
  input.addEventListener("input", () => {
    input.value = input.value.replace(/\D/g, "").slice(0, PIN_LENGTH);
    if (input.value.length === PIN_LENGTH) void go();
  });
  form.addEventListener("submit", (e) => { e.preventDefault(); void go(); });
  el.querySelector("#lock-forgot")?.addEventListener("click", showForgot);
  if (opts.cancel) el.querySelector("#lock-cancel")!.addEventListener("click", opts.cancel);
  input.focus();
  return { input, msg, btn };
}

function showSetup(confirmOf?: string) {
  if (confirmOf == null) {
    pinForm({
      title: "Set a PIN for this app",
      text: "The app holds team-only project data. Choose a 6-digit PIN; you'll need it each time you open the app.",
      label: "New 6-digit PIN", submit: "Continue", forgot: false,
      onPin: async (pin) => {
        const c = checkNewPin(pin);
        if (!c.ok) return c.reason;
        showSetup(pin);
        return null;
      },
    });
    return;
  }
  pinForm({
    title: "Confirm your PIN",
    text: "Enter the same 6 digits again.",
    label: "Confirm 6-digit PIN", submit: "Set PIN", forgot: false,
    onPin: async (pin) => {
      if (pin !== confirmOf) {
        showSetup();
        const m = document.getElementById("lock-msg");
        if (m) m.textContent = "The PINs didn't match. Start again.";
        return null;
      }
      write(K.pin, await hashPin(pin));
      write(K.fails, { n: 0, until: 0 } satisfies Fails);
      unlocked();
      return null;
    },
  });
}

function showUnlock(rec: PinRecord) {
  guardedPinForm({
    title: "Enter your PIN",
    text: "Unlock the Vantique offline app.",
    label: "6-digit PIN", submit: "Unlock", forgot: true, wrong: "Wrong PIN.",
    check: (pin) => verifyPin(pin, rec),
    onOk: () => unlocked(),
  });
}

/**
 * A PIN form with the wrong-attempt lockout (5 free tries, then 30 s doubling up to 24 h, surviving restarts).
 * Used for the app PIN and the admin's master PIN; both count towards the same persisted counter.
 */
function guardedPinForm(o: { title: string; text: string; label: string; submit: string; forgot: boolean; wrong: string; cancel?: () => void; check: (pin: string) => Promise<boolean>; onOk: () => void }) {
  const { input, msg, btn } = pinForm({
    title: o.title, text: o.text, label: o.label, submit: o.submit, forgot: o.forgot, cancel: o.cancel,
    onPin: async (pin) => {
      if (remainingLockMs(fails().until, now()) > 0) return null;
      if (pin.length !== PIN_LENGTH) return `Enter all ${PIN_LENGTH} digits.`;
      if (await o.check(pin)) {
        write(K.fails, { n: 0, until: 0 } satisfies Fails);
        o.onOk();
        return null;
      }
      const n = fails().n + 1;
      const wait = lockoutMs(n);
      write(K.fails, { n, until: wait ? now() + wait : 0 } satisfies Fails);
      if (wait) {
        startWait();
        return null;
      }
      const left = lockoutMs(n + 1) ? "Next wrong PIN starts a wait." : "";
      return `${o.wrong} ${left}`.trim();
    },
  });
  const wait = document.getElementById("lock-wait")!;
  const startWait = () => {
    clearInterval(ticker);
    input.disabled = true;
    btn.disabled = true;
    // Announce once (live region); the countdown itself is not live, so screen readers aren't spammed every second.
    msg.textContent = "Too many wrong PINs. Wait before trying again.";
    const tick = () => {
      const ms = remainingLockMs(fails().until, now());
      if (ms > 0) {
        wait.textContent = `Try again in ${formatWait(ms)}`;
        return;
      }
      clearInterval(ticker);
      wait.textContent = "";
      input.disabled = false;
      btn.disabled = false;
      msg.textContent = "You can try again now.";
      input.focus();
    };
    tick();
    ticker = setInterval(tick, 1000);
  };
  if (remainingLockMs(fails().until, now()) > 0) startWait();
}

/** "Forgot PIN?": only the admin's master PIN clears the app PIN. Sign-in, unsynced changes and data are kept. */
function showForgot() {
  guardedPinForm({
    title: "Forgot your PIN?",
    text: "Ask your admin to enter the master PIN. Your app PIN is then cleared and you set a new one. Your sign-in, unsynced changes and project data stay on this device.",
    label: "Admin master PIN", submit: "Reset my PIN", forgot: false, wrong: "That is not the master PIN.",
    cancel: () => lock(),
    check: (pin) => verifyMasterPin(pin),
    onOk: () => {
      resetPin();
      showSetup();
      const m = document.getElementById("lock-msg");
      if (m) m.textContent = "PIN cleared. Choose a new 6-digit PIN.";
    },
  });
}

/* ---------- lifecycle ---------- */

let onFirstUnlock: (() => void) | null = null;

function unlocked() {
  hideLock();
  const f = onFirstUnlock;
  onFirstUnlock = null;
  f?.();
}

let onboarding: LockOptions | null = null;

/** Shows the right screen: expired, first-run onboarding (server + sign-in), PIN setup, or unlock. */
function lock() {
  if (isExpired(BUILD_TIME, EXPIRY_DAYS, now())) return showExpired();
  const rec = storedPin();
  if (!rec) {
    if (onboarding?.needsOnboarding()) return onboarding.onboard(() => showSetup());
    return showSetup();
  }
  showUnlock(rec);
}
/** Locks the app now (menu → Lock). */
export function lockNow() {
  lock();
}

export type LockOptions = {
  /** True when first-run steps must come before the PIN (no sign-in yet). */
  needsOnboarding: () => boolean;
  /** Runs the first-run steps on lockScreen(), then calls done() to continue with PIN setup. */
  onboard: (done: () => void) => void;
};

/**
 * Starts the lock. `boot` runs once, after the first successful unlock; it is where the dataset is fetched.
 * Re-locks on resume after more than 2 minutes in the background, and on expiry while open.
 */
export function startLock(boot: () => void, opts?: LockOptions) {
  onFirstUnlock = boot;
  onboarding = opts ?? null;
  if (import.meta.env.DEV) console.info(`[lock] build ${__BUILD_TIME__}, expiry ${EXPIRY_DAYS} days, ${daysLeft(BUILD_TIME, EXPIRY_DAYS, Date.now())} days left`);
  lock();

  let hiddenAt: number | null = null;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      hiddenAt = Date.now();
      return;
    }
    const away = needsRelock(hiddenAt, Date.now()) || (hiddenAt != null && Date.now() < hiddenAt); // clock moved back: be safe
    hiddenAt = null;
    if (away || isExpired(BUILD_TIME, EXPIRY_DAYS, now())) lock();
  });
  // Expiry can pass while the app stays open.
  setInterval(() => {
    if (isExpired(BUILD_TIME, EXPIRY_DAYS, now())) lock();
  }, 60 * 60_000);
}
