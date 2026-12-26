/** Settings: server address, account, sync status and "Sync problems" (Retry / Discard), app info. */
import { ago } from "../core/format.ts";
import { normalizeServerUrl } from "../core/url.ts";
import { ping } from "../sync/api.ts";
import * as engine from "../sync/engine.ts";
import { describe } from "../sync/ops.ts";
import { dependents } from "../sync/queue-core.ts";
import { defaultServerUrl, lastUser, serverUrl, session, sessionExpired, setServerUrl } from "../sync/session.ts";
import { roleLabel } from "./auth.ts";
import { confirmDialog, esc, toast } from "./dom.ts";

export type SettingsDeps = {
  signIn: () => void;
  signOut: () => void;
  lockNow: () => void;
  projectName: (id: number) => string | null;
  appInfo: () => { build: string; expiry: string; data: string };
};

const STATE_TEXT: Record<engine.Status["state"], string> = {
  idle: "Up to date", syncing: "Syncing…", offline: "Offline", "signed-out": "Not signed in", expired: "Sign in again", error: "Sync problem", "no-server": "No server address",
};

export function statusLine(): string {
  const s = engine.status();
  const parts = [s.state === "idle" ? `Synced ${ago(s.lastSync, Date.now())}` : STATE_TEXT[s.state]];
  if (s.pending) parts.push(`${s.pending} pending`);
  if (s.failed) parts.push(`${s.failed} need attention`);
  return parts.join(" · ");
}

export function renderSettings(root: HTMLElement, deps: SettingsDeps) {
  const s = session();
  const st = engine.status();
  const items = engine.items();
  const me = s?.user.id ?? lastUser()?.user.id ?? null;
  const failed = items.filter((x) => x.status === "failed" && x.userId === me);
  const pending = items.filter((x) => x.status === "pending" && x.userId === me);
  const others = items.filter((x) => x.status !== "done" && x.userId !== me);
  const srv = serverUrl();
  const line = (x: (typeof items)[number]) => esc(describe(x.type, x.data, x.projectId ? deps.projectName(x.projectId) : null));
  const info = deps.appInfo();
  root.innerHTML = `<div class="settings">
    <section class="panel" aria-labelledby="set-acc"><h2 id="set-acc">Account</h2>
      ${s ? `<p><strong>${esc(s.user.name)}</strong> · ${esc(roleLabel(s.user.role))}</p><p class="muted small">${esc([s.user.email, s.user.phone].filter(Boolean).join(" · "))}</p>
        <div class="row"><button type="button" class="btn ghost" data-act="signout">Sign out</button><button type="button" class="btn ghost" data-act="lock">Lock now</button></div>`
      : `<p>${sessionExpired() ? "Your sign-in has expired or was revoked. Sign in again; your unsynced changes are kept." : "Not signed in. Sign in to edit project data, add leads and sync."}</p>
        <div class="row"><button type="button" class="btn primary" data-act="signin">Sign in</button><button type="button" class="btn ghost" data-act="lock">Lock now</button></div>`}
    </section>

    <section class="panel" aria-labelledby="set-sync"><h2 id="set-sync">Sync</h2>
      <p class="sync-line"><span class="dot ${esc(st.state)}" aria-hidden="true"></span>${esc(statusLine())}</p>
      ${st.message && st.state !== "idle" ? `<p class="muted small">${esc(st.message)}</p>` : ""}
      ${st.progress ? `<p class="small">${esc(st.progress)}</p>` : ""}
      <p class="muted small">Last sync: ${st.lastSync ? esc(new Date(st.lastSync).toLocaleString("en-IN")) : "never"} · ${pending.length} change${pending.length === 1 ? "" : "s"} waiting</p>
      <div class="row"><button type="button" class="btn primary" data-act="sync"${s ? "" : " disabled"}>Sync now</button>${failed.length > 1 ? `<button type="button" class="btn ghost" data-act="retryall">Retry all</button>` : ""}</div>
      <h3 class="sub" id="problems">Sync problems${failed.length ? ` (${failed.length})` : ""}</h3>
      ${failed.length ? `<ul class="problems">${failed.map((x) => `<li>
          <div><strong>${line(x)}</strong><p class="err small">${esc(x.error ?? "Refused by the server.")}</p><p class="muted small">${esc(new Date(x.at).toLocaleString("en-IN"))}</p></div>
          <div class="row"><button type="button" class="btn ghost sm" data-retry="${esc(x.opId)}">Retry</button><button type="button" class="btn danger sm" data-discard="${esc(x.opId)}">Discard</button></div>
        </li>`).join("")}</ul><p class="muted small">Tip: edit the item again in the project to fix it; that also retries it.</p>` : `<p class="muted small">None.</p>`}
      ${pending.length ? `<details class="pending-list"><summary>Waiting to sync (${pending.length})</summary><ul>${pending.map((x) => `<li>${line(x)}${x.upload ? ` <span class="muted small">${Math.floor((x.upload.received / Math.max(1, x.upload.size)) * 100)}% uploaded</span>` : ""}</li>`).join("")}</ul></details>` : ""}
      ${others.length ? `<div class="notice"><p>${others.length} change${others.length === 1 ? " was" : "s were"} made by ${esc(others[0] && lastUser()?.user.id === others[0].userId ? lastUser()!.user.name : "another account")} on this device. Only that account can send ${others.length === 1 ? "it" : "them"}.</p><button type="button" class="btn danger sm" data-act="discard-others">Discard them</button></div>` : ""}
    </section>

    <section class="panel" aria-labelledby="set-srv"><h2 id="set-srv">Server address</h2>
      <form class="srv-form" novalidate>
        <label for="set-url">Address</label>
        <input id="set-url" name="url" type="url" inputmode="url" autocapitalize="off" spellcheck="false" placeholder="https://app.example.com" value="${esc(srv)}" aria-describedby="set-url-msg" />
        <p id="set-url-msg" class="small" role="status" aria-live="polite">${srv.startsWith("http:") ? "Plain http: use only on the office Wi-Fi." : ""}${defaultServerUrl() ? ` Built-in default: ${esc(defaultServerUrl())}` : ""}</p>
        <div class="row"><button type="button" class="btn ghost" data-act="test">Test connection</button><button type="submit" class="btn primary">Save</button></div>
      </form>
    </section>

    <section class="panel" aria-labelledby="set-app"><h2 id="set-app">This app</h2>
      <dl class="kv"><dt>Build</dt><dd>${esc(info.build)}</dd><dt>Expiry</dt><dd>${esc(info.expiry)}</dd><dt>Bundled data</dt><dd>${esc(info.data)}</dd></dl>
      <p class="muted small">Team only. Forgot your PIN? Lock the app and tap "Forgot PIN?": your admin enters the master PIN.</p>
    </section>
  </div>`;

  const act = (name: string, f: () => void) => root.querySelector(`[data-act="${name}"]`)?.addEventListener("click", f);
  act("signin", deps.signIn);
  act("signout", deps.signOut);
  act("lock", deps.lockNow);
  act("sync", () => void engine.syncNow(true));
  act("retryall", () => void engine.retryAll());
  act("discard-others", async () => {
    if (await confirmDialog("Discard changes?", `Discard ${others.length} unsynced change(s) made by another account? This cannot be undone.`, "Discard", true)) await engine.discardOtherUsers();
  });
  root.querySelectorAll<HTMLButtonElement>("[data-retry]").forEach((b) => b.addEventListener("click", () => void engine.retry(b.dataset.retry!)));
  root.querySelectorAll<HTMLButtonElement>("[data-discard]").forEach((b) => b.addEventListener("click", async () => {
    const id = b.dataset.discard!;
    const deps2 = dependents(items, id).length;
    const ok = await confirmDialog("Discard this change?", `It will not be sent to the server${deps2 ? `, and ${deps2} later change(s) that depend on it will be discarded too` : ""}. This cannot be undone.`, "Discard", true);
    if (!ok) return;
    try {
      const n = await engine.discard(id);
      toast(`${n} change${n === 1 ? "" : "s"} discarded.`);
    } catch (e) {
      toast((e as Error).message, "err");
    }
  }));

  const form = root.querySelector<HTMLFormElement>(".srv-form")!;
  const input = form.querySelector<HTMLInputElement>("#set-url")!;
  const msg = form.querySelector<HTMLElement>("#set-url-msg")!;
  const check = () => {
    const c = normalizeServerUrl(input.value);
    if (!c.ok) {
      msg.textContent = c.reason;
      msg.className = "small err";
      input.setAttribute("aria-invalid", "true");
      input.focus();
      return null;
    }
    input.removeAttribute("aria-invalid");
    input.value = c.url;
    return c;
  };
  act("test", async () => {
    const c = check();
    if (!c) return;
    msg.className = "small";
    msg.textContent = "Testing…";
    try {
      const p = await ping(c.url);
      msg.className = "small ok";
      msg.textContent = `Connected. Server time ${new Date(p.time).toLocaleString("en-IN")}.${c.insecure ? " Plain http: use only on the office Wi-Fi." : ""}`;
    } catch (e) {
      msg.className = "small err";
      msg.textContent = (e as Error).message;
    }
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const c = check();
    if (!c) return;
    if (c.url !== serverUrl() && s && !(await confirmDialog("Change server?", "Your sign-in belongs to the current server. After changing the address you may need to sign in again.", "Change"))) return;
    setServerUrl(c.url);
    msg.className = "small ok";
    msg.textContent = `Saved.${c.insecure ? " Plain http: use only on the office Wi-Fi." : ""}`;
    toast("Server address saved.");
    // Optional server (owner request 2026-12-16): once an address is added, sign in so the latest data is pulled.
    if (!s) root.querySelector<HTMLButtonElement>('[data-act="signin"]')?.click();
    else if (navigator.onLine) void engine.syncNow(true);
  });
}
