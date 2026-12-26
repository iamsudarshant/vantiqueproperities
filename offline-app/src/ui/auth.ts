/**
 * First-run steps (server address → sign in) and the in-app "Sign in again" screen.
 * Rendered on the lock-style full-screen card so the app behind it stays blocked.
 */
import { normalizeServerUrl } from "../core/url.ts";
import { ROLE_LABEL } from "../core/domain.ts";
import { hideLockScreen, lockScreen } from "../lock.ts";
import { login, ping, signInError } from "../sync/api.ts";
import { lastUser, serverUrl, setServerUrl, type Session } from "../sync/session.ts";
import { esc } from "./dom.ts";

function serverStep(o: { onDone: () => void; cancel?: () => void; skip?: () => void; intro: string }) {
  const el = lockScreen(`<h1 class="lock-title">Server address</h1>
    <p class="lock-text">${o.intro}</p>
    <form class="lock-form" novalidate>
      <label class="lock-label" for="srv-url">Server address</label>
      <input id="srv-url" class="lock-input text" type="url" inputmode="url" autocomplete="url" autocapitalize="off" spellcheck="false"
        placeholder="https://app.example.com" value="${esc(serverUrl())}" aria-describedby="srv-hint lock-msg" />
      <p id="srv-hint" class="lock-text muted small">Ask the office for the address. On office Wi-Fi it may look like http://192.168.1.20:3000.</p>
      <p id="lock-msg" class="lock-msg" aria-live="assertive"></p>
      <button class="lock-btn" type="submit">Test and continue</button>
    </form>
    ${o.skip ? `<button class="lock-btn secondary" type="button" id="srv-skip" data-skip-server>Skip, use the data on this device</button>
    <p class="lock-text muted small">You can add the server later in Settings to get the latest data and send your changes.</p>` : ""}
    ${o.cancel ? `<button class="lock-link" type="button" id="srv-cancel">Cancel</button>` : ""}`);
  const input = el.querySelector<HTMLInputElement>("#srv-url")!;
  const msg = el.querySelector<HTMLElement>("#lock-msg")!;
  const btn = el.querySelector<HTMLButtonElement>(".lock-btn")!;
  el.querySelector("#srv-cancel")?.addEventListener("click", () => o.cancel!());
  el.querySelector("#srv-skip")?.addEventListener("click", () => o.skip!());
  el.querySelector("form")!.addEventListener("submit", async (e) => {
    e.preventDefault();
    const c = normalizeServerUrl(input.value);
    if (!c.ok) {
      msg.textContent = c.reason;
      input.focus();
      return;
    }
    btn.disabled = true;
    msg.textContent = "Testing the connection…";
    try {
      await ping(c.url);
      setServerUrl(c.url);
      o.onDone();
    } catch (err) {
      msg.textContent = (err as Error).message;
      input.focus();
    } finally {
      btn.disabled = false;
    }
  });
  input.focus();
}

function signInStep(o: { onDone: (s: Session) => void; cancel?: () => void; skip?: () => void; reason?: string; changeServer: () => void }) {
  const last = lastUser();
  const el = lockScreen(`<h1 class="lock-title">Sign in</h1>
    <p class="lock-text">${esc(o.reason ?? "Use your Vantique account: the email or mobile number and the 6-digit MPIN you use on the website.")}</p>
    <form class="lock-form" novalidate>
      <label class="lock-label" for="si-id">Email or mobile number</label>
      <input id="si-id" class="lock-input text" type="text" inputmode="email" autocomplete="username" autocapitalize="off" spellcheck="false" value="${esc(last?.identifier ?? "")}" />
      <label class="lock-label" for="si-mpin">MPIN</label>
      <input id="si-mpin" class="lock-input" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="current-password" aria-describedby="lock-msg" />
      <p id="lock-msg" class="lock-msg" aria-live="assertive"></p>
      <button class="lock-btn" type="submit">Sign in</button>
    </form>
    <p class="lock-text muted small">Server: ${esc(serverUrl())} · <button class="lock-link inline" type="button" id="si-server">Change</button></p>
    ${o.skip ? `<button class="lock-btn secondary" type="button" id="si-skip" data-skip-signin>Skip, use the data on this device</button>` : ""}
    ${o.cancel ? `<button class="lock-link" type="button" id="si-cancel">Cancel</button>` : ""}`);
  const id = el.querySelector<HTMLInputElement>("#si-id")!;
  const mpin = el.querySelector<HTMLInputElement>("#si-mpin")!;
  const msg = el.querySelector<HTMLElement>("#lock-msg")!;
  const btn = el.querySelector<HTMLButtonElement>(".lock-btn")!;
  el.querySelector("#si-server")!.addEventListener("click", o.changeServer);
  el.querySelector("#si-cancel")?.addEventListener("click", () => o.cancel!());
  el.querySelector("#si-skip")?.addEventListener("click", () => o.skip!());
  mpin.addEventListener("input", () => { mpin.value = mpin.value.replace(/\D/g, "").slice(0, 6); });
  el.querySelector("form")!.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (id.value.trim().length < 5) { msg.textContent = "Enter your email or mobile number."; id.focus(); return; }
    if (!/^\d{6}$/.test(mpin.value)) { msg.textContent = "Enter your 6-digit MPIN."; mpin.focus(); return; }
    btn.disabled = true;
    msg.textContent = "Signing in…";
    try {
      const s = await login(id.value, mpin.value);
      mpin.value = "";
      o.onDone(s);
    } catch (err) {
      msg.textContent = signInError(err);
      mpin.value = "";
      mpin.focus();
    } finally {
      btn.disabled = false;
    }
  });
  (id.value ? mpin : id).focus();
}

/**
 * First run: server address → sign in → `done` (PIN setup follows). Both steps are optional (owner request
 * 2026-12-16): "Skip" goes straight to PIN setup and the app lists the data bundled in the APK. Adding a server
 * later (Settings) and signing in pulls the latest data and sends offline changes.
 */
export function onboard(done: () => void) {
  const skip = () => done();
  const toServer = () => serverStep({
    onDone: toSignIn,
    skip,
    intro: "Welcome. This app works offline with the project data already on this device. To get the latest data and send your changes, enter the server address and sign in (optional).",
  });
  const toSignIn = (): void => signInStep({ onDone: () => done(), skip, changeServer: toServer });
  toServer();
}

/** In-app sign-in (after sign-out or an expired session). Resolves with the session, or null when cancelled. */
export function signInScreen(reason?: string): Promise<Session | null> {
  return new Promise((resolve) => {
    const cancel = () => { hideLockScreen(); resolve(null); };
    const toSignIn = () => signInStep({
      reason,
      cancel,
      changeServer: () => serverStep({ onDone: toSignIn, cancel: toSignIn, intro: "Enter the address of the Vantique server." }),
      onDone: (s) => { hideLockScreen(); resolve(s); },
    });
    if (!serverUrl()) serverStep({ onDone: toSignIn, cancel, intro: "Enter the address of the Vantique server." });
    else toSignIn();
  });
}

export const roleLabel = (r: string | null | undefined) => (r ? (ROLE_LABEL[r] ?? r) : "");
