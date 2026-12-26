import maplibregl from "maplibre-gl";
import type { FeatureCollection, Point } from "geojson";
import "maplibre-gl/dist/maplibre-gl.css";
import "./styles.css";
import { lockNow, startLock } from "./lock.ts";
import { daysLeft } from "./lock-core.ts";
import { canEdit, contactRoleLabel, mediaRoleLabel, whatsappHref } from "./core/domain.ts";
import { groupIndian, inrFull, inrShort } from "./core/format.ts";
import { resolveMediaUrl } from "./core/url.ts";
import { logout } from "./sync/api.ts";
import * as engine from "./sync/engine.ts";
import { mergeRows, pickDetail } from "./sync/merge.ts";
import { counts, overlayStaff, pendingLocations } from "./sync/queue-core.ts";
import { clearSession, queueOwnerId, serverUrl, session, sessionExpired, onSessionChange } from "./sync/session.ts";
import type { StaffBlock, StaffView } from "./sync/types.ts";
import { onboard, roleLabel, signInScreen } from "./ui/auth.ts";
import { $, confirmDialog, dialogOpen, esc, handleBack, toast } from "./ui/dom.ts";
import * as edit from "./ui/editors.ts";
import { newLead, renderLeads, type LeadDeps } from "./ui/leads.ts";
import { MAP_BOUNDS, mapStyle } from "./ui/map-style.ts";
import { renderSettings, statusLine } from "./ui/settings.ts";

/* ---------- data ---------- */

type Row = {
  id: number; s: string; n: string; st: string; t: string | null; d: string | null; di: string | null; ta: string | null;
  pin: string | null; c: string | null; u: number | null; ls: string; lat: number | null; lng: number | null; r: string;
  pm: number | null; px: number | null; pc: string; a: string | null; img: string | null; ini: string; logo: string | null;
  /** Lowest builder asking price (from the server's change feed / newer bundles). */
  ap?: number | null;
};
type Meta = {
  exportedAt: string; snapshot: string | null; projects: number; located: number; changeCursor?: number | null;
  districts: { value: string; n: number }[]; statuses: { value: string; n: number }[]; types: { value: string; n: number }[];
};
type Media = { id: number; kind: string; url: string; width: number | null; height: number | null; attribution: string | null; rightsHolder: string | null; role?: string; title?: string | null; posterUrl?: string | null };
type Detail = {
  id: number; name: string; status: string; projectType: string | null; developer: string | null; district: string | null; taluka: string | null;
  pincode: string | null; completion: string | null; earliestCompletion: string | null; totalUnits: number | null; lat: number | null; lng: number | null;
  reraIds: string; priceMin: number | null; priceMax: number | null; priceConfidence: string; address: string | null; rawAddress: string | null;
  approximate: string | null; description: string | null; locationStatus: string; locationAccuracyM: number | null; locationSourceName: string | null;
  confidence: string; lastVerifiedAt: string | null; badge: { ini: string; logo: string | null };
  reraAddress: Record<string, string | null> | null;
  registrations: { reraId: string; registeredName: string; status: string; projectTypeRaw: string | null; promoter: string | null; registrationDate: string | null; originalCompletion: string | null; proposedCompletion: string | null; totalUnits: number | null; snapshotAsOf: string; sourceName: string; sourceUrl?: string | null; attribution?: string | null }[];
  history: { reraId: string; field: string; oldValue: string | null; newValue: string | null; snapshotAsOf: string }[];
  configurations: { label: string; carpetMin: number | null; carpetMax: number | null; priceMin: number | null; priceMax: number | null; confidence: string }[];
  media: Media[];
  nearby: { layer: string; label: string; name: string; status: string; distanceM: number }[];
  staff?: StaffBlock | null;
};

const STATUS: Record<string, { label: string; color: string }> = {
  ongoing: { label: "Ongoing", color: "#0f766e" },
  ongoing_extended: { label: "Ongoing (extended)", color: "#c2410c" },
  completed: { label: "Completed", color: "#1d4ed8" },
  lapsed: { label: "Lapsed", color: "#6b7280" },
  deregistered: { label: "Deregistered", color: "#6b7280" },
  abeyance: { label: "Abeyance", color: "#6b7280" },
};
const TYPE: Record<string, string> = { residential: "Residential", commercial: "Commercial", mixed: "Mixed use", plotted: "Plotted", others: "Others" };
const statusLabel = (s: string) => STATUS[s]?.label ?? s;
const statusColor = (s: string) => STATUS[s]?.color ?? "#6b7280";
const typeLabel = (t: string | null) => (t ? (TYPE[t] ?? t) : "—");

const nf = new Intl.NumberFormat("en-IN");
function price(min: number | null, max: number | null, conf: string): string {
  if (!min || conf === "unavailable") return "Price on request";
  return max && max > min ? `${inrShort(min)} – ${inrShort(max)}` : `From ${inrShort(min)}`;
}
function monthYear(v: string | null): string {
  if (!v) return "—";
  const [y, m] = v.split("-").map(Number);
  if (!y) return v;
  return m ? new Date(y, m - 1, 1).toLocaleDateString("en-IN", { month: "short", year: "numeric" }) : String(y);
}
const day = (v: string | null | undefined) => (v ? new Date(v).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—");
const media = (u: string | null | undefined) => resolveMediaUrl(u, serverUrl() || null);

let bundledRows: Row[] = [];
let rows: Row[] = [];
let meta: Meta;
const hay = new Map<number, string>();
const byId = new Map<number, Row>();
const detailCache = new Map<number, Record<string, Detail>>();

async function json<T>(url: string): Promise<T> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return (await r.json()) as T;
}

function norm(s: string) {
  return s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");
}

let locSig = "";
/** Effective list: bundle + server changes + pending location pins. */
function rebuildRows() {
  const locs = pendingLocations(engine.items());
  locSig = [...locs].map(([k, v]) => `${k}:${v.lat},${v.lng}`).join("|");
  const ov = engine.overrides() as Map<number, { removed: boolean; index: Row | null }>;
  rows = mergeRows(bundledRows, ov, locs);
  byId.clear();
  for (const r of rows) {
    byId.set(r.id, r);
    if (!hay.has(r.id) || ov.has(r.id)) hay.set(r.id, norm([r.n, r.d, r.r, r.di, r.ta, r.a, r.pin].filter(Boolean).join(" ")));
  }
}

/* ---------- session-aware header ---------- */

const me = () => session()?.user ?? null;
const editable = () => canEdit(me()?.role);
const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";

let lastAnnounced = "";
function renderChrome() {
  const u = me();
  const st = engine.status();
  $("user-avatar").textContent = u ? initials(u.name) : "?";
  $("user-name").textContent = u ? u.name : sessionExpired() ? "Sign in again" : "Not signed in";
  $("user-role").textContent = u ? roleLabel(u.role) : "";
  const pill = $("sync-pill");
  pill.dataset.state = st.state;
  $("sync-text").textContent = st.state === "syncing" ? "Syncing…" : st.pending + st.failed ? `${st.pending + st.failed} pending` : st.state === "idle" ? "Synced" : st.state === "offline" ? "Offline" : st.state === "expired" ? "Sign in" : st.state === "error" ? "Retry" : "Not synced";
  pill.setAttribute("aria-label", `Sync status: ${statusLine()}. Open sync settings.`);
  const say = `${statusLine()}${st.message && st.state !== "idle" && st.state !== "syncing" ? `. ${st.message}` : ""}`;
  if (st.state !== "syncing" && say !== lastAnnounced) {
    lastAnnounced = say;
    $("sync-live").textContent = say;
  }
  $("tab-dot").hidden = !(st.failed > 0 || sessionExpired());
  // Banner: what needs the user's attention.
  const b = $("banner");
  const n = counts(engine.items(), queueOwnerId());
  let html = "";
  if (!u && sessionExpired()) html = `<span>Your sign-in has expired. ${n.pending + n.failed ? `${n.pending + n.failed} unsynced change(s) are kept.` : ""}</span><button type="button" class="btn sm primary" data-act="signin">Sign in again</button>`;
  else if (!u) html = `<span>Viewing offline data. Sign in to edit and sync.</span><button type="button" class="btn sm primary" data-act="signin">Sign in</button>`;
  else if (n.failed) html = `<span>${n.failed} change(s) could not be saved on the server.</span><button type="button" class="btn sm" data-act="problems">Review</button>`;
  b.innerHTML = html;
  b.hidden = !html;
}

function menu(open: boolean) {
  const m = $("user-menu");
  const btn = $("user-btn");
  if (!open) {
    m.hidden = true;
    btn.setAttribute("aria-expanded", "false");
    return;
  }
  const u = me();
  m.innerHTML = `<div class="menu-head" role="presentation">${u ? `<strong>${esc(u.name)}</strong><span>${esc(roleLabel(u.role))}${u.email ? ` · ${esc(u.email)}` : ""}</span>` : `<strong>Not signed in</strong><span>${esc(serverUrl() || "No server address")}</span>`}</div>
    <button type="button" role="menuitem" data-m="sync"${u ? "" : " disabled"}>Sync now</button>
    <button type="button" role="menuitem" data-m="settings">Settings</button>
    <button type="button" role="menuitem" data-m="lock">Lock app</button>
    ${u ? `<button type="button" role="menuitem" data-m="signout">Sign out</button>` : `<button type="button" role="menuitem" data-m="signin">Sign in</button>`}`;
  m.hidden = false;
  btn.setAttribute("aria-expanded", "true");
  m.querySelector<HTMLButtonElement>("button:not([disabled])")?.focus();
}

async function doSignIn() {
  menu(false);
  const s = await signInScreen(sessionExpired() ? "Your sign-in has expired or was revoked. Sign in again; your unsynced changes are kept." : undefined);
  if (s) {
    toast(`Signed in as ${s.user.name} (${roleLabel(s.user.role)}).`);
    void engine.syncNow(true);
  }
  refreshAll();
}
async function doSignOut() {
  menu(false);
  const c = counts(engine.items(), queueOwnerId());
  const n = c.pending + c.failed;
  const ok = await confirmDialog(
    "Sign out?",
    n ? `${n} change(s) have not reached the server yet. They stay on this device and are sent when you sign in again with the same account.` : "You can still view the offline data. Sign in again to edit and sync.",
    "Sign out", n > 0,
  );
  if (!ok) return;
  if (navigator.onLine && session()) {
    try { await logout(); } catch { /* the token is dropped locally anyway */ }
  }
  clearSession();
  await engine.forgetLeads();
  toast(n ? "Signed out. Unsynced changes are kept on this device." : "Signed out.");
  refreshAll();
}

/* ---------- filters & list ---------- */

const state = { q: "", district: "", status: "", type: "", sort: "name", pinned: false };
let filtered: Row[] = [];
let shown = 0;
const PAGE = 60;

function apply(keepScroll = false) {
  const terms = norm(state.q.trim()).split(/\s+/).filter(Boolean);
  filtered = rows.filter((r) =>
    (!state.district || r.di === state.district) &&
    (!state.status || r.st === state.status) &&
    (!state.type || r.t === state.type) &&
    (!state.pinned || r.lat != null) &&
    (terms.length === 0 || terms.every((t) => (hay.get(r.id) ?? "").includes(t))),
  );
  const pr = (r: Row) => (r.ap ?? (r.pm && r.pc !== "unavailable" ? r.pm : null)) ?? Infinity;
  const by: Record<string, (a: Row, b: Row) => number> = {
    name: (a, b) => a.n.localeCompare(b.n),
    completion: (a, b) => (a.c ?? "9999").localeCompare(b.c ?? "9999"),
    units: (a, b) => (b.u ?? -1) - (a.u ?? -1),
    price: (a, b) => pr(a) - pr(b),
  };
  filtered.sort(by[state.sort] ?? by.name);
  $("count").textContent = `${nf.format(filtered.length)} of ${nf.format(rows.length)} projects${filtered.length ? "" : " · try fewer filters"}`;
  const keep = keepScroll ? Math.max(shown, PAGE) : PAGE;
  const top = $("view-list").scrollTop;
  $("list").innerHTML = "";
  shown = 0;
  renderMore(keep);
  if (keepScroll) $("view-list").scrollTop = top;
  updateMapData();
}

function card(r: Row): string {
  const area = [r.ta, r.di].filter(Boolean).join(", ");
  const img = media(r.img);
  const logo = media(r.logo);
  const thumb = img
    ? `<img class="thumb" src="${esc(img)}" alt="" loading="lazy" decoding="async" />`
    : `<span class="thumb mono" aria-hidden="true">${logo ? `<img src="${esc(logo)}" alt="" />` : esc(r.ini || r.n.slice(0, 2))}</span>`;
  const priceText = r.ap ? `From ${inrShort(r.ap)}` : price(r.pm, r.px, r.pc);
  return `<li><button type="button" class="card" data-id="${r.id}">
    ${thumb}
    <span class="card-main">
      <span class="card-top"><span class="name">${esc(r.n)}</span><span class="status" style="--c:${statusColor(r.st)}">${esc(statusLabel(r.st))}</span></span>
      <span class="dev">${esc(r.d ?? "Developer not recorded")}</span>
      <span class="area">${esc(area || r.a || "—")}${r.lat == null ? ` · <em>location pending</em>` : ""}</span>
      <span class="facts"><span>${esc(monthYear(r.c))}</span><span>${r.u ? `${nf.format(r.u)} units` : "Units —"}</span><span>${esc(priceText)}</span></span>
    </span>
  </button></li>`;
}

function renderMore(n = PAGE) {
  if (shown >= filtered.length) return;
  const next = filtered.slice(shown, shown + n);
  $("list").insertAdjacentHTML("beforeend", next.map(card).join(""));
  shown += next.length;
}

/* ---------- detail ---------- */

async function bundledDetail(id: number): Promise<Detail | null> {
  const b = id % 256;
  if (!detailCache.has(b)) detailCache.set(b, await json(`data/details/${String(b).padStart(3, "0")}.json`));
  return detailCache.get(b)![id] ?? null;
}
async function loadDetail(id: number): Promise<Detail | null> {
  const [b, ov] = await Promise.all([bundledDetail(id).catch(() => null), engine.overrideDetail<Detail>(id)]);
  return pickDetail(b, ov);
}

let openId: number | null = null;
let current: { p: Detail; staff: StaffView } | null = null;
let showAllHistory = false;

const badge = (x: { pending?: boolean; problem?: boolean }) =>
  x.problem ? `<span class="badge err">Sync problem</span>` : x.pending ? `<span class="badge pend">Pending sync</span>` : "";
const editBtn = (act: string, label: string, extra = "") => `<button type="button" class="btn sm ghost" data-act="${act}"${extra}>${esc(label)}</button>`;

function editCtx(): edit.EditCtx | null {
  if (!current) return null;
  const u = me();
  const loc = current.staff.location;
  return {
    projectId: current.p.id, projectName: current.p.name, userId: u?.id ?? null, userName: u?.name ?? "staff",
    staff: current.staff, lat: loc?.lat ?? current.p.lat, lng: loc?.lng ?? current.p.lng,
  };
}

function renderDetail(p: Detail, keepScroll: boolean) {
  const staff = overlayStaff(p.staff ?? null, engine.items(), p.id, engine.idMapNow());
  current = { p, staff };
  const canE = editable();
  const signedIn = !!me();
  const area = [p.taluka, p.district].filter(Boolean).join(", ");
  const loc = staff.location;
  const lat = loc?.lat ?? p.lat;
  const lng = loc?.lng ?? p.lng;
  // Photos: bundled/served project media plus staff media (deduplicated), and queued uploads.
  const seen = new Set<string>();
  const imgs: { url: string; title: string | null }[] = [];
  for (const m of p.media) {
    const u = media(m.url);
    if (u && (m.kind === "image" || /\.(jpe?g|png|webp|avif)$/i.test(m.url)) && !seen.has(u)) { seen.add(u); imgs.push({ url: u, title: m.title ?? null }); }
  }
  for (const m of staff.media) {
    const u = media(m.url);
    if (u && m.kind === "image" && m.status === "ready" && !seen.has(u)) { seen.add(u); imgs.push({ url: u, title: m.title }); }
  }
  const docs = p.media.filter((m) => !(m.kind === "image" || /\.(jpe?g|png|webp|avif)$/i.test(m.url)));
  const fact = (k: string, v: string) => `<div class="fact"><dt>${esc(k)}</dt><dd>${v}</dd></div>`;
  const section = (id: string, title: string, body: string, actions = "") =>
    body || actions ? `<section class="d-sec" aria-labelledby="sec-${id}"><div class="sec-head"><h3 id="sec-${id}">${esc(title)}</h3>${actions ? `<div class="sec-actions">${actions}</div>` : ""}</div>${body}</section>` : "";
  const signInHint = !signedIn ? `<button type="button" class="btn sm ghost" data-act="signin">Sign in to edit</button>` : "";
  const carpet = (a: number | null, b: number | null) => (a ? `${nf.format(a)}${b && b !== a ? `–${nf.format(b)}` : ""} sq ft` : b ? `${nf.format(b)} sq ft` : "—");

  const cfgBody = staff.configurations.length
    ? `<ul class="cfg-list">${staff.configurations.map((c) => `<li class="cfg">
        <div class="cfg-top"><strong>${esc(c.label)}</strong>${badge(c)}</div>
        <dl class="cfg-facts">
          <div><dt>Carpet</dt><dd>${esc(carpet(c.carpetMin, c.carpetMax))}</dd></div>
          <div><dt>Builder asking</dt><dd>${c.askingPrice ? `${esc(inrFull(c.askingPrice))} <span class="muted">(${esc(inrShort(c.askingPrice))})</span>` : "—"}</dd></div>
          <div><dt>Sellable</dt><dd>${c.sellablePrice ? `${esc(inrFull(c.sellablePrice))} <span class="muted">(${esc(inrShort(c.sellablePrice))})</span>` : "—"}</dd></div>
          <div><dt>Units available</dt><dd>${c.unitsAvailable ?? "—"}</dd></div>
        </dl>
        ${c.notes ? `<p class="small">${esc(c.notes)}</p>` : ""}
        ${canE ? `<div class="row">${editBtn("cfg-edit", "Edit", ` data-id="${esc(c.id)}" aria-label="Edit ${esc(c.label)}"`)}${editBtn("cfg-del", "Delete", ` data-id="${esc(c.id)}" aria-label="Delete ${esc(c.label)}"`)}</div>` : ""}
      </li>`).join("")}</ul>`
    : "";
  // The bundle's published table comes from the same rows as the staff configurations: show it only without a staff block.
  const legacyCfg = staff.missing && p.configurations.length
    ? `<div class="table-wrap"><table><caption class="muted small">${staff.configurations.length ? "Published (MahaRERA / listing) figures" : ""}</caption><thead><tr><th scope="col">Type</th><th scope="col">Carpet</th><th scope="col">Price</th></tr></thead><tbody>${p.configurations
      .map((c) => `<tr><td>${esc(c.label)}</td><td>${esc(carpet(c.carpetMin, c.carpetMax))}</td><td>${esc(price(c.priceMin, c.priceMax, c.confidence))}</td></tr>`).join("")}</tbody></table></div>`
    : "";

  const contactsBody = staff.contacts.length
    ? `<ul class="contacts">${staff.contacts.map((c) => {
      const wa = whatsappHref(c.phone);
      return `<li class="contact">
        <div class="cfg-top"><strong>${esc(c.name)}</strong>${c.isPrimary ? `<span class="badge">Primary</span>` : ""}${badge(c)}</div>
        <p class="small muted">${esc(contactRoleLabel(c.role))}${c.designation ? ` · ${esc(c.designation)}` : ""}</p>
        <div class="row wrap">
          ${c.phone ? `<a class="btn sm ghost" href="tel:${esc(c.phone)}">Call ${esc(c.phone)}</a>` : ""}
          ${wa ? `<a class="btn sm ghost" href="${esc(wa)}" target="_blank" rel="noopener">WhatsApp</a>` : ""}
          ${c.altPhone ? `<a class="btn sm ghost" href="tel:${esc(c.altPhone)}">Alt ${esc(c.altPhone)}</a>` : ""}
          ${c.email ? `<a class="btn sm ghost" href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : ""}
        </div>
        ${c.notes ? `<p class="small">${esc(c.notes)}</p>` : ""}
        ${canE ? `<div class="row">${editBtn("ct-edit", "Edit", ` data-id="${esc(c.id)}" aria-label="Edit ${esc(c.name)}"`)}${editBtn("ct-del", "Delete", ` data-id="${esc(c.id)}" aria-label="Delete ${esc(c.name)}"`)}</div>` : ""}
      </li>`;
    }).join("")}</ul>`
    : `<p class="muted small">No site contacts yet.</p>`;

  const staffMedia = staff.media.length
    ? `<ul class="media-list">${staff.media.map((m) => {
      const u = media(m.url);
      const thumb = m.localOpId && !m.url ? `<span class="mthumb" data-preview="${esc(m.localOpId)}" aria-hidden="true"></span>` : m.kind === "image" && u ? `<img class="mthumb" src="${esc(u)}" alt="" loading="lazy" />` : `<span class="mthumb doc" aria-hidden="true">${esc(m.kind === "video" ? "VIDEO" : "DOC")}</span>`;
      const title = esc(m.title || mediaRoleLabel(m.role));
      return `<li>${thumb}<div><div class="cfg-top">${u ? `<a href="${esc(u)}" target="_blank" rel="noopener">${title}</a>` : `<span>${title}</span>`}${badge(m)}</div>
        <p class="small muted">${esc(mediaRoleLabel(m.role))}${m.status && m.status !== "ready" ? ` · ${esc(m.status)}` : ""}${m.isCover ? " · cover" : ""}${!u && m.url ? " · available when the server address is set" : ""}</p></div></li>`;
    }).join("")}</ul>`
    : "";
  const docsBody = docs.length ? `<ul class="near">${docs.map((m) => { const u = media(m.url); return `<li>${u ? `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(m.title || (m.role ? mediaRoleLabel(m.role) : m.kind.replace(/_/g, " ")))}</a>` : `<span>${esc(m.kind)}</span>`}<span class="muted small">${esc(m.rightsHolder ?? m.attribution ?? "")}</span></li>`; }).join("")}</ul>` : "";

  const ra = p.reraAddress ? Object.entries(p.reraAddress).filter(([, v]) => v) : [];
  const hist = showAllHistory ? p.history : p.history.slice(0, 40);

  $("d-body").innerHTML = `
    ${imgs.length ? `<div class="gallery" role="list" aria-label="Photos">${imgs.map((m) => `<img role="listitem" src="${esc(m.url)}" alt="${esc(m.title ?? "")}" loading="lazy" decoding="async" />`).join("")}</div>` : ""}
    <div class="d-head">
      <span class="status" style="--c:${statusColor(p.status)}">${esc(statusLabel(p.status))}</span>
      <h2 id="d-name">${esc(p.name)}</h2>
      <p class="dev">${esc(p.developer ?? "Developer not recorded")}</p>
      <p class="area">${esc(area || "—")}${p.pincode ? ` · ${esc(p.pincode)}` : ""}</p>
      ${canE ? `<div class="row wrap head-actions"><button type="button" class="btn sm primary" data-act="lead-add">+ Walk-in lead</button>${editBtn("media-add", "+ Photo / document")}</div>` : ""}
    </div>
    <dl class="facts-grid">
      ${fact("Completion", esc(monthYear(p.completion)))}
      ${p.earliestCompletion ? fact("Earliest completion", esc(monthYear(p.earliestCompletion))) : ""}
      ${fact("Possession", `${esc(day(staff.possessionDate))}${staff.possessionPending ? " ·" : ""}`)}
      ${fact("Soft possession", esc(day(staff.softPossessionDate)))}
      ${fact("Units", p.totalUnits ? nf.format(p.totalUnits) : "—")}
      ${fact("Price", esc(price(p.priceMin, p.priceMax, p.priceConfidence)))}
      ${fact("Type", esc(typeLabel(p.projectType)))}
      ${fact("RERA", esc(p.reraIds || "—"))}
      ${fact("Location", lat != null ? `${esc(loc ? "Field pin" : p.locationStatus)}${p.approximate && !loc ? ` · ${esc(p.approximate)}` : ""}` : "Pending")}
    </dl>
    <div class="d-cols">
    ${section("cfg", "Configurations & prices", cfgBody + legacyCfg || `<p class="muted small">No configurations yet.</p>`, canE ? editBtn("cfg-add", "+ Add") : signInHint)}
    ${section("poss", "Possession", `<dl class="kv"><dt>Possession date</dt><dd>${esc(day(staff.possessionDate))}</dd><dt>Soft possession</dt><dd>${esc(day(staff.softPossessionDate))}</dd></dl>${staff.possessionPending ? badge({ pending: true }) : ""}`, canE ? editBtn("poss-edit", "Edit") : signInHint)}
    ${section("loc", "Location", `<p>${esc(p.address ?? p.rawAddress ?? "—")}</p>
      ${lat != null && lng != null ? `<p class="small">${lat.toFixed(6)}, ${lng.toFixed(6)}${loc ? ` · ±${nf.format(loc.accuracyM)} m · ${esc(loc.evidence)} ${badge(loc)}` : p.locationAccuracyM ? ` · ±${nf.format(p.locationAccuracyM)} m` : ""}</p>` : `<p class="small muted">No pin yet.</p>`}
      ${p.locationSourceName && !loc ? `<p class="muted small">Pin source: ${esc(p.locationSourceName)}</p>` : ""}`, (lat != null ? `<button type="button" class="btn sm ghost" data-act="show-map">Map</button>` : "") + (canE ? editBtn("loc-edit", lat != null ? "Update" : "Set location") : signInHint))}
    ${section("ct", "Site contacts", signedIn || staff.contacts.length ? contactsBody : `<p class="muted small">Sign in to see and add site contacts.</p>`, canE ? editBtn("ct-add", "+ Add") : signInHint)}
    ${section("media", "Photos & documents", staffMedia + docsBody || `<p class="muted small">No photos or documents yet.</p>`, canE ? editBtn("media-add", "+ Add") : "")}
    ${section("about", "About", p.description ? `<p>${esc(p.description)}</p>` : "")}
    ${section("rera-addr", "Address as filed with MahaRERA", ra.length ? `<dl class="kv">${ra.map(([k, v]) => `<dt>${esc(k.replace(/([A-Z])/g, " $1").replace(/_/g, " ").toLowerCase())}</dt><dd>${esc(v)}</dd>`).join("")}</dl>` : "")}
    ${section("regs", "MahaRERA registrations", p.registrations.map((r) => `<div class="reg">
        <div class="reg-top"><strong>${esc(r.reraId)}</strong><span class="status" style="--c:${statusColor(r.status)}">${esc(statusLabel(r.status))}</span></div>
        <div>${esc(r.registeredName)}</div>
        <div class="muted">${esc(r.promoter ?? "")}${r.projectTypeRaw ? ` · ${esc(r.projectTypeRaw)}` : ""}</div>
        <div class="reg-dates"><span>Registered ${esc(day(r.registrationDate))}</span><span>Original completion ${esc(monthYear(r.originalCompletion))}</span><span>Proposed ${esc(monthYear(r.proposedCompletion))}</span>${r.totalUnits ? `<span>${nf.format(r.totalUnits)} units</span>` : ""}</div>
        <div class="muted small">${esc(r.sourceName)} · as of ${esc(day(r.snapshotAsOf))}</div>
      </div>`).join(""))}
    ${section("near", "Nearby (straight-line estimate)", p.nearby.length ? `<ul class="near">${p.nearby.map((n) => `<li><span>${esc(n.label)}: ${esc(n.name)}</span><span>${n.distanceM >= 1000 ? `${(n.distanceM / 1000).toFixed(1)} km` : `${Math.round(n.distanceM)} m`}</span></li>`).join("")}</ul>` : "")}
    ${section("hist", "Registration history", p.history.length ? `<ul class="hist">${hist.map((h) => `<li><span class="muted small">${esc(day(h.snapshotAsOf))} · ${esc(h.reraId)}</span><span>${esc(h.field)}: ${esc(h.oldValue ?? "—")} → ${esc(h.newValue ?? "—")}</span></li>`).join("")}</ul>${p.history.length > hist.length ? `<button type="button" class="btn sm ghost" data-act="hist-all">Show all ${p.history.length} changes</button>` : ""}` : "")}
    </div>
    <p class="muted small credits">Confidence: ${esc(p.confidence)}${p.lastVerifiedAt ? ` · verified ${esc(day(p.lastVerifiedAt))}` : ""} · offline copy of ${esc(day(meta.exportedAt))}${engine.overrides().has(p.id) ? " · updated from the server" : ""}${p.staff?.updatedAt ? ` · field data ${esc(day(p.staff.updatedAt))}` : ""}</p>
    ${[...p.media].some((m) => m.attribution || m.rightsHolder) ? `<p class="muted small credits">Images: ${esc([...new Set(p.media.map((m) => m.attribution ?? m.rightsHolder).filter(Boolean))].join(" · "))}</p>` : ""}
  `;
  // Previews of photos still waiting for upload.
  $("d-body").querySelectorAll<HTMLElement>("[data-preview]").forEach(async (el) => {
    const u = await edit.previewUrl(el.dataset.preview!);
    if (u) el.style.backgroundImage = `url("${u}")`;
  });
  ($("d-map") as HTMLButtonElement).hidden = lat == null;
  if (!keepScroll) $("d-body").scrollTop = 0;
}

async function openDetail(id: number, push = true) {
  const p = await loadDetail(id);
  if (!p) {
    toast("This project is no longer available.", "warn");
    return;
  }
  openId = id;
  showAllHistory = false;
  renderDetail(p, false);
  const el = $("detail");
  el.hidden = false;
  $("d-back").focus();
  if (push) history.pushState({ detail: id }, "");
}
async function refreshDetail() {
  if (openId == null) return;
  const p = await loadDetail(openId);
  if (!p) return closeDetail();
  renderDetail(p, true);
}
let detailOpener: HTMLElement | null = null;
function closeDetail() {
  $("detail").hidden = true;
  openId = null;
  current = null;
  if (detailOpener?.isConnected) detailOpener.focus();
}

async function detailAction(act: string, id: string | undefined) {
  const c = editCtx();
  if (act === "signin") return void doSignIn();
  if (act === "hist-all") { showAllHistory = true; return void refreshDetail(); }
  if (act === "show-map") return void $("d-map").click();
  if (!c) return;
  if (act === "lead-add") return newLead(leadDeps, c.projectId);
  if (!editable()) return void doSignIn();
  switch (act) {
    case "cfg-add": return edit.editConfig(c, null);
    case "cfg-edit": return edit.editConfig(c, id!);
    case "cfg-del": return void edit.deleteConfig(c, current!.staff.configurations.find((x) => String(x.id) === id)!.id);
    case "poss-edit": return edit.editPossession(c);
    case "loc-edit": return edit.editLocation(c);
    case "ct-add": return edit.editContact(c, null);
    case "ct-edit": return edit.editContact(c, id!);
    case "ct-del": return void edit.deleteContact(c, current!.staff.contacts.find((x) => String(x.id) === id)!.id);
    case "media-add": return edit.addMedia(c);
  }
}

/* ---------- map ---------- */

let map: maplibregl.Map | null = null;

function pinsGeoJSON(): FeatureCollection {
  return {
    type: "FeatureCollection",
    features: filtered.filter((r) => r.lat != null && r.lng != null).map((r) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [r.lng!, r.lat!] },
      properties: { id: r.id, n: r.n, c: statusColor(r.st), ini: r.ini || r.n.slice(0, 2).toUpperCase() },
    })),
  };
}

function initMap() {
  if (map) return;
  map = new maplibregl.Map({
    container: "map",
    style: mapStyle(),
    center: [72.95, 19.1],
    zoom: 10,
    minZoom: 6,
    maxZoom: 18,
    maxBounds: MAP_BOUNDS,
    attributionControl: { compact: true },
  });
  if (import.meta.env.DEV) (window as unknown as { __map: maplibregl.Map }).__map = map;
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
  map.addControl(new maplibregl.GeolocateControl({ trackUserLocation: false }), "bottom-right");
  map.on("load", () => {
    map!.addSource("pins", { type: "geojson", data: pinsGeoJSON(), cluster: true, clusterRadius: 44, clusterMaxZoom: 15 });
    map!.addLayer({ id: "clusters", type: "circle", source: "pins", filter: ["has", "point_count"],
      paint: { "circle-color": "#1b2333", "circle-radius": ["step", ["get", "point_count"], 16, 20, 20, 100, 26], "circle-stroke-width": 3, "circle-stroke-color": "#fffdf9" } });
    map!.addLayer({ id: "cluster-count", type: "symbol", source: "pins", filter: ["has", "point_count"],
      layout: { "text-field": ["get", "point_count_abbreviated"], "text-font": ["Noto Sans Medium"], "text-size": 13 }, paint: { "text-color": "#fff" } });
    map!.addLayer({ id: "points", type: "circle", source: "pins", filter: ["!", ["has", "point_count"]],
      paint: { "circle-color": "#fff", "circle-radius": 13, "circle-stroke-width": 3, "circle-stroke-color": ["get", "c"] } });
    map!.addLayer({ id: "point-ini", type: "symbol", source: "pins", filter: ["!", ["has", "point_count"]],
      layout: { "text-field": ["get", "ini"], "text-font": ["Noto Sans Medium"], "text-size": 11, "text-allow-overlap": true }, paint: { "text-color": "#1b2333" } });
    map!.on("click", "clusters", async (e) => {
      const f = e.features?.[0];
      if (!f) return;
      const src = map!.getSource("pins") as maplibregl.GeoJSONSource;
      const zoom = await src.getClusterExpansionZoom(f.properties!.cluster_id as number);
      map!.easeTo({ center: (f.geometry as Point).coordinates as [number, number], zoom });
    });
    map!.on("click", "points", (e) => {
      const f = e.features?.[0];
      if (f) void openDetail(Number(f.properties!.id));
    });
    for (const l of ["clusters", "points"]) {
      map!.on("mouseenter", l, () => (map!.getCanvas().style.cursor = "pointer"));
      map!.on("mouseleave", l, () => (map!.getCanvas().style.cursor = ""));
    }
  });
}
function updateMapData() {
  const src = map?.getSource("pins") as maplibregl.GeoJSONSource | undefined;
  src?.setData(pinsGeoJSON());
}

/* ---------- views ---------- */

type View = "list" | "map" | "leads" | "settings";
let view: View = "list";
const wideMq = window.matchMedia("(min-width: 1000px)");
const isWide = () => wideMq.matches;

function showView(v: View) {
  view = v;
  const split = isWide() && (v === "list" || v === "map");
  document.body.classList.toggle("split", split);
  document.body.dataset.view = v;
  document.querySelectorAll<HTMLElement>(".view").forEach((s) => {
    const id = s.id.slice(5);
    s.classList.toggle("active", split ? id === "list" || id === "map" : id === v);
  });
  document.querySelectorAll<HTMLButtonElement>(".tab").forEach((b) => {
    const on = b.dataset.view === v || (split && b.dataset.view === "list");
    b.classList.toggle("active", on);
    if (on) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  $("proj-controls").hidden = v === "leads" || v === "settings";
  if (v === "map" || split) {
    initMap();
    requestAnimationFrame(() => map?.resize());
  }
  if (v === "leads") renderLeads($("view-leads"), leadDeps);
  if (v === "settings") renderSettingsView(true);
}

function renderSettingsView(force = false) {
  const root = $("view-settings");
  // Don't wipe what the user is typing (e.g. the server address).
  if (!force && root.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement) return;
  renderSettings(root, {
    signIn: () => void doSignIn(),
    signOut: () => void doSignOut(),
    lockNow: () => lockNow(),
    projectName: (id) => byId.get(id)?.n ?? null,
    appInfo: () => {
      const built = Date.parse(__BUILD_TIME__);
      return {
        build: day(new Date(built).toISOString()),
        expiry: __EXPIRY_DAYS__ > 0 ? `${daysLeft(built, __EXPIRY_DAYS__, Date.now())} days left (${__EXPIRY_DAYS__}-day copy)` : "No expiry",
        data: meta ? `${nf.format(meta.projects)} projects, exported ${day(meta.exportedAt)}` : "—",
      };
    },
  });
}

const leadDeps: LeadDeps = {
  projectName: (id) => byId.get(id)?.n ?? null,
  searchProjects: (q) => {
    const terms = norm(q).split(/\s+/).filter(Boolean);
    const out: { id: number; name: string; area: string }[] = [];
    for (const r of rows) {
      if (terms.every((t) => (hay.get(r.id) ?? "").includes(t))) out.push({ id: r.id, name: r.n, area: [r.ta, r.di].filter(Boolean).join(", ") });
      if (out.length >= 8) break;
    }
    return out;
  },
  openProject: (id) => void openDetail(id),
  signIn: () => void doSignIn(),
};

function refreshAll() {
  renderChrome();
  if (view === "leads") renderLeads($("view-leads"), leadDeps);
  if (view === "settings") renderSettingsView();
  void refreshDetail();
}

/* ---------- boot ---------- */

function fillSelect(id: string, items: { value: string; n: number }[], label: (v: string) => string) {
  const s = $<HTMLSelectElement>(id);
  s.insertAdjacentHTML("beforeend", items.map((i) => `<option value="${esc(i.value)}">${esc(label(i.value))} (${nf.format(i.n)})</option>`).join(""));
}

async function boot() {
  [meta, bundledRows] = await Promise.all([json<Meta>("data/meta.json"), json<Row[]>("data/index.json")]);
  for (const r of bundledRows) hay.set(r.id, norm([r.n, r.d, r.r, r.di, r.ta, r.a, r.pin].filter(Boolean).join(" ")));
  try {
    await engine.init({ metaCursor: meta.changeCursor ?? 0 });
  } catch (e) {
    console.error(e);
    toast("This device's storage could not be opened: editing and sync are off until the app restarts.", "err");
  }
  rebuildRows();
  $("meta-line").textContent = `${nf.format(rows.length)} projects · RERA data as of ${day(meta.snapshot)} · works offline`;
  fillSelect("f-district", meta.districts, (v) => v);
  fillSelect("f-status", meta.statuses, statusLabel);
  fillSelect("f-type", meta.types, (v) => typeLabel(v));

  let t: ReturnType<typeof setTimeout> | undefined;
  $("q").addEventListener("input", (e) => {
    clearTimeout(t);
    t = setTimeout(() => { state.q = (e.target as HTMLInputElement).value; apply(); }, 120);
  });
  const bind = (id: string, key: "district" | "status" | "type" | "sort") =>
    $(id).addEventListener("change", (e) => { state[key] = (e.target as HTMLSelectElement).value; apply(); });
  bind("f-district", "district"); bind("f-status", "status"); bind("f-type", "type"); bind("f-sort", "sort");
  $("f-pinned").addEventListener("change", (e) => { state.pinned = (e.target as HTMLInputElement).checked; apply(); });
  $("f-reset").addEventListener("click", () => {
    Object.assign(state, { q: "", district: "", status: "", type: "", sort: "name", pinned: false });
    ($("q") as HTMLInputElement).value = "";
    for (const id of ["f-district", "f-status", "f-type"]) ($(id) as HTMLSelectElement).value = "";
    ($("f-sort") as HTMLSelectElement).value = "name";
    ($("f-pinned") as HTMLInputElement).checked = false;
    apply();
  });
  $("list").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>(".card");
    if (b) { detailOpener = b; void openDetail(Number(b.dataset.id)); }
  });
  new IntersectionObserver((es) => { if (es.some((x) => x.isIntersecting)) renderMore(); }, { root: $("view-list"), rootMargin: "800px" }).observe($("more"));
  document.querySelectorAll<HTMLButtonElement>(".tab").forEach((b) => b.addEventListener("click", () => showView(b.dataset.view as View)));
  wideMq.addEventListener("change", () => showView(view === "map" && isWide() ? "list" : view));
  $("d-back").addEventListener("click", () => history.back());
  $("d-body").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-act]");
    if (b) void detailAction(b.dataset.act!, b.dataset.id);
  });
  $("d-map").addEventListener("click", async () => {
    const lat = current?.staff.location?.lat ?? current?.p.lat;
    const lng = current?.staff.location?.lng ?? current?.p.lng;
    if (lat == null || lng == null) return;
    history.back();
    showView("map");
    const go = () => map!.flyTo({ center: [lng, lat], zoom: 16 });
    if (map!.loaded()) go(); else map!.once("load", go);
  });
  $("detail").addEventListener("keydown", (e) => { if (e.key === "Escape" && !dialogOpen()) history.back(); });
  window.addEventListener("popstate", (e) => {
    if (handleBack()) return;
    const id = (e.state as { detail?: number } | null)?.detail;
    if (id != null) { if (id !== openId) void openDetail(id, false); }
    else if (openId != null) closeDetail();
  });

  // Header: account menu, sync pill, banner.
  $("user-btn").addEventListener("click", () => menu($("user-menu").hidden));
  $("user-menu").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-m]");
    if (!b) return;
    menu(false);
    const m = b.dataset.m;
    if (m === "sync") void engine.syncNow(true);
    if (m === "settings") showView("settings");
    if (m === "lock") lockNow();
    if (m === "signout") void doSignOut();
    if (m === "signin") void doSignIn();
  });
  $("user-menu").addEventListener("keydown", (e) => {
    const items = [...$("user-menu").querySelectorAll<HTMLButtonElement>("button:not([disabled])")];
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Escape") { menu(false); $("user-btn").focus(); }
    if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length]?.focus(); }
    if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length]?.focus(); }
  });
  document.addEventListener("click", (e) => {
    if (!$("user-menu").hidden && !(e.target as HTMLElement).closest("#user-menu, #user-btn")) menu(false);
  });
  $("sync-pill").addEventListener("click", () => {
    showView("settings");
    if (session()) void engine.syncNow(true);
  });
  $("banner").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-act]");
    if (b?.dataset.act === "signin") void doSignIn();
    if (b?.dataset.act === "problems") { showView("settings"); setTimeout(() => document.getElementById("problems")?.scrollIntoView(), 50); }
  });

  engine.onChange((k) => {
    if (k === "data") {
      rebuildRows();
      apply(true);
    }
    if (k === "queue") {
      const sig = [...pendingLocations(engine.items())].map(([id, v]) => `${id}:${v.lat},${v.lng}`).join("|");
      if (sig !== locSig) { rebuildRows(); apply(true); }
    }
    renderChrome();
    if (view === "leads" && (k === "leads" || k === "queue")) renderLeads($("view-leads"), leadDeps);
    if (view === "settings") renderSettingsView();
    if ((k === "data" || k === "queue") && openId != null) void refreshDetail();
  });
  onSessionChange(() => refreshAll());

  apply();
  renderChrome();
  showView("list");
}

// The PIN lock (and build-expiry check) comes first: no project data is fetched or rendered until it is unlocked.
// First run: server address → sign in → set PIN (see src/ui/auth.ts). Server and sign-in can be skipped.
startLock(
  () => {
    boot().catch((e) => {
      $("meta-line").textContent = "Offline data could not be loaded.";
      console.error(e);
    });
  },
  { needsOnboarding: () => !session(), onboard },
);
