/**
 * Edit dialogs for project field data: configurations & prices, possession dates, location, site contacts,
 * photos & documents. Every save queues an op (src/sync) and is shown at once with a "Pending sync" badge.
 */
import maplibregl from "maplibre-gl";
import {
  CONFIG_TYPES, CONFIG_TYPE_LABEL, CONTACT_ROLES, DOC_ROLES, FLAT_CODES, MAX_UPLOAD_BYTES, PHOTO_ROLES, UNIT_TYPES, VIDEO_ROLES,
  checkConfigForm, checkContactForm, defaultRoleFor, fileKind, formatBytes, roleFitsFile, unitLabel, type ConfigForm,
} from "../core/domain.ts";
import { groupIndian, isIsoDate } from "../core/format.ts";
import { betterFix, clampAccuracy, gpsDone, gpsEvidence, inRegion, GPS_WINDOW_MS, type Fix } from "../core/geo.ts";
import * as engine from "../sync/engine.ts";
import * as ops from "../sync/ops.ts";
import type { Ref, StaffConfig, StaffContact, StaffView } from "../sync/types.ts";
import { bindMoney, confirmDialog, esc, field, fieldError, nextId, openDialog, options, toast } from "./dom.ts";
import { MAP_BOUNDS, mapStyle } from "./map-style.ts";

export type EditCtx = {
  projectId: number;
  projectName: string;
  userId: number | null;
  userName: string;
  staff: StaffView;
  lat: number | null;
  lng: number | null;
};

const ctxOf = (c: EditCtx) => ({ userId: c.userId });
const saved = (what: string) => toast(`${what} saved on this device. It will sync when online.`);

/* ---------- configurations ---------- */

export function editConfig(c: EditCtx, cfgId: Ref | null) {
  const cur: StaffConfig | undefined = cfgId == null ? undefined : c.staff.configurations.find((x) => String(x.id) === String(cfgId));
  const ids = { type: nextId(), unit: nextId(), from: nextId(), j1: nextId(), j2: nextId(), j3: nextId(), custom: nextId(), cmin: nextId(), cmax: nextId(), ask: nextId(), sell: nextId(), units: nextId(), notes: nextId() };
  const unitSel = cur?.unitType ?? (cur?.customLabel ? "CUSTOM" : cur ? "" : "2BHK");
  const flatOpts = UNIT_TYPES.filter((u) => FLAT_CODES.includes(u.code));
  const jodi = cur?.jodiUnits ?? [];
  const num = (v: number | null | undefined) => (v == null ? "" : String(v));
  const body = `
    <fieldset class="seg"><legend>Type</legend>
      ${CONFIG_TYPES.map((t) => `<label class="seg-opt"><input type="radio" name="configType" value="${t}"${(cur?.configType ?? "standard") === t ? " checked" : ""} /> ${esc(CONFIG_TYPE_LABEL[t])}</label>`).join("")}
    </fieldset>
    <div class="grid2">
      <div data-show="standard converted">${field("Unit type", `<select id="${ids.unit}" name="unitType"><option value="">Choose…</option>${options(UNIT_TYPES.map((u) => ({ code: u.code, label: u.label })), unitSel)}<option value="CUSTOM"${unitSel === "CUSTOM" ? " selected" : ""}>Other (custom label)</option></select>`, ids.unit)}</div>
      <div data-show="converted">${field("Converted from (optional)", `<select id="${ids.from}" name="convertedFrom"><option value="">—</option>${options(flatOpts.map((u) => ({ code: u.code, label: u.label })), cur?.convertedFrom)}</select>`, ids.from)}</div>
      <div data-show="custom">${field("Custom label", `<input id="${ids.custom}" name="customLabel" maxlength="60" value="${esc(cur?.customLabel ?? "")}" />`, ids.custom)}</div>
    </div>
    <div class="grid3" data-show="jodi">
      ${[ids.j1, ids.j2, ids.j3].map((id, i) => field(`Unit ${i + 1}${i === 2 ? " (optional)" : ""}`, `<select id="${id}" name="jodi${i}"><option value="">—</option>${options(flatOpts.map((u) => ({ code: u.code, label: u.label })), jodi[i])}</select>`, id)).join("")}
    </div>
    <div class="grid2">
      ${field("Carpet min (sq ft)", `<input id="${ids.cmin}" name="carpetMin" inputmode="numeric" value="${num(cur?.carpetMin)}" />`, ids.cmin)}
      ${field("Carpet max (sq ft)", `<input id="${ids.cmax}" name="carpetMax" inputmode="numeric" value="${num(cur?.carpetMax)}" />`, ids.cmax)}
    </div>
    <div class="grid2">
      ${field("Builder asking price (₹)", `<input id="${ids.ask}" name="askingPrice" inputmode="numeric" autocomplete="off" value="${cur?.askingPrice ? groupIndian(cur.askingPrice) : ""}" aria-describedby="${ids.ask}-hint" />`, ids.ask, "Whole rupees")}
      ${field("Sellable price (₹, optional)", `<input id="${ids.sell}" name="sellablePrice" inputmode="numeric" autocomplete="off" value="${cur?.sellablePrice ? groupIndian(cur.sellablePrice) : ""}" aria-describedby="${ids.sell}-hint" />`, ids.sell, "Whole rupees")}
    </div>
    <div class="grid2">
      ${field("Units available", `<input id="${ids.units}" name="unitsAvailable" inputmode="numeric" value="${num(cur?.unitsAvailable)}" />`, ids.units)}
    </div>
    ${field("Notes", `<textarea id="${ids.notes}" name="notes" rows="2" maxlength="500">${esc(cur?.notes ?? "")}</textarea>`, ids.notes)}`;
  openDialog({
    title: cur ? `Edit ${cur.label}` : "Add configuration",
    body, submit: "Save", wide: true,
    onOpen: (dlg) => {
      bindMoney(dlg.querySelector(`#${ids.ask}`)!, dlg.querySelector(`#${ids.ask}-hint`));
      bindMoney(dlg.querySelector(`#${ids.sell}`)!, dlg.querySelector(`#${ids.sell}-hint`));
      const sync = () => {
        const t = (dlg.querySelector<HTMLInputElement>("input[name=configType]:checked")?.value ?? "standard");
        const unit = dlg.querySelector<HTMLSelectElement>(`#${ids.unit}`)!.value;
        dlg.querySelectorAll<HTMLElement>("[data-show]").forEach((el) => {
          const keys = el.dataset.show!.split(" ");
          el.hidden = !(keys.includes(t) || (keys.includes("custom") && t === "standard" && unit === "CUSTOM"));
        });
      };
      dlg.addEventListener("change", sync);
      sync();
    },
    onSubmit: async (form, dlg) => {
      const fd = new FormData(form);
      const s = (k: string) => String(fd.get(k) ?? "");
      const f: ConfigForm = {
        configType: s("configType"), unitType: s("unitType"), convertedFrom: s("convertedFrom"), jodiUnits: [s("jodi0"), s("jodi1"), s("jodi2")],
        customLabel: s("customLabel"), carpetMin: s("carpetMin"), carpetMax: s("carpetMax"), askingPrice: s("askingPrice"), sellablePrice: s("sellablePrice"),
        unitsAvailable: s("unitsAvailable"), notes: s("notes"),
      };
      const r = checkConfigForm(f);
      if (!r.ok) return fieldError(dlg, r.error, r.field === "jodi" ? "jodi0" : r.field);
      await engine.add(cur ? ops.configUpdate(c.projectId, cur.id, r.value, ctxOf(c)) : ops.configAdd(c.projectId, r.value, ctxOf(c)));
      saved("Configuration");
    },
  });
}

export async function deleteConfig(c: EditCtx, cfgId: Ref) {
  const cur = c.staff.configurations.find((x) => String(x.id) === String(cfgId));
  if (!cur || !(await confirmDialog("Delete configuration?", `Delete “${cur.label}” from ${c.projectName}?`, "Delete", true))) return;
  await engine.add(ops.configDelete(c.projectId, cur.id, ctxOf(c)));
  saved("Deletion");
}

/* ---------- possession ---------- */

export function editPossession(c: EditCtx) {
  const a = nextId(), b = nextId();
  openDialog({
    title: "Possession dates",
    body: `<div class="grid2">
      ${field("Possession date", `<div class="with-btn"><input id="${a}" name="possessionDate" type="date" value="${esc(c.staff.possessionDate ?? "")}" /><button type="button" class="btn ghost sm" data-clear="${a}">Clear</button></div>`, a)}
      ${field("Soft-possession date", `<div class="with-btn"><input id="${b}" name="softPossessionDate" type="date" value="${esc(c.staff.softPossessionDate ?? "")}" /><button type="button" class="btn ghost sm" data-clear="${b}">Clear</button></div>`, b)}
    </div><p class="hint">Leave a date empty to clear it.</p>`,
    submit: "Save",
    onOpen: (dlg) => dlg.querySelectorAll<HTMLButtonElement>("[data-clear]").forEach((btn) => btn.addEventListener("click", () => {
      const i = dlg.querySelector<HTMLInputElement>(`#${btn.dataset.clear}`)!;
      i.value = "";
      i.focus();
    })),
    onSubmit: async (form, dlg) => {
      const fd = new FormData(form);
      const p = String(fd.get("possessionDate") ?? "") || null;
      const s = String(fd.get("softPossessionDate") ?? "") || null;
      if (p && !isIsoDate(p)) return fieldError(dlg, "Possession date is not a valid date.", "possessionDate");
      if (s && !isIsoDate(s)) return fieldError(dlg, "Soft-possession date is not a valid date.", "softPossessionDate");
      await engine.add(ops.possession(c.projectId, p, s, ctxOf(c)));
      saved("Possession dates");
    },
  });
}

/* ---------- location ---------- */

export function editLocation(c: EditCtx) {
  const acc = nextId(), ev = nextId(), st = nextId();
  const start = c.staff.location ?? (c.lat != null && c.lng != null ? { lat: c.lat, lng: c.lng, accuracyM: 50, evidence: "" } : null);
  let pos: { lat: number; lng: number } | null = start ? { lat: start.lat, lng: start.lng } : null;
  let map: maplibregl.Map | null = null;
  let marker: maplibregl.Marker | null = null;
  let watch: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stopGps = () => {
    if (watch != null) navigator.geolocation.clearWatch(watch);
    watch = null;
    clearTimeout(timer);
  };
  openDialog({
    title: "Project location",
    wide: true,
    body: `<p class="hint">Use GPS while standing at the project, or drag the pin on the map. Tap the map to move the pin there.</p>
      <div class="loc-tools"><button type="button" class="btn primary" id="${st}-gps">Use GPS</button><span id="${st}" class="loc-status" role="status" aria-live="polite">${pos ? `Pin at ${pos.lat.toFixed(6)}, ${pos.lng.toFixed(6)}` : "No pin yet"}</span></div>
      <div class="loc-map" id="${st}-map" role="application" aria-label="Map. Drag the pin to the project's position."></div>
      <div class="grid2">
        ${field("Accuracy (metres)", `<input id="${acc}" name="accuracyM" inputmode="numeric" value="${start ? clampAccuracy(start.accuracyM) : ""}" />`, acc, "1–5000. GPS fills this in.")}
        ${field("Evidence", `<input id="${ev}" name="evidence" maxlength="300" value="${esc(start?.evidence ?? "")}" />`, ev, "How the position was found.")}
      </div>`,
    submit: "Save location",
    onClose: () => { stopGps(); map?.remove(); },
    onOpen: (dlg) => {
      const status = dlg.querySelector<HTMLElement>(`#${st}`)!;
      const accIn = dlg.querySelector<HTMLInputElement>(`#${acc}`)!;
      const evIn = dlg.querySelector<HTMLInputElement>(`#${ev}`)!;
      const gpsBtn = dlg.querySelector<HTMLButtonElement>(`#${st}-gps`)!;
      const place = (lat: number, lng: number, source: "gps" | "map") => {
        pos = { lat, lng };
        if (!marker) {
          marker = new maplibregl.Marker({ draggable: true, color: "#b08d57" }).setLngLat([lng, lat]).addTo(map!);
          marker.on("dragend", () => {
            const p = marker!.getLngLat();
            place(p.lat, p.lng, "map");
          });
        } else marker.setLngLat([lng, lat]);
        if (source === "map") {
          stopGps();
          gpsBtn.disabled = false;
          if (!accIn.value || Number(accIn.value) < 10) accIn.value = "25";
          evIn.value = `Pin placed on the map by ${c.userName}`.slice(0, 300);
          status.textContent = `Pin moved to ${lat.toFixed(6)}, ${lng.toFixed(6)}`;
        }
      };
      map = new maplibregl.Map({
        container: dlg.querySelector<HTMLElement>(`#${st}-map`)!,
        style: mapStyle(),
        center: pos ? [pos.lng, pos.lat] : [72.95, 19.1],
        zoom: pos ? 16 : 10,
        minZoom: 6, maxZoom: 18, maxBounds: MAP_BOUNDS,
        attributionControl: { compact: true },
      });
      map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
      map.on("load", () => map!.resize());
      if (pos) place(pos.lat, pos.lng, "gps");
      map.on("click", (e) => place(e.lngLat.lat, e.lngLat.lng, "map"));
      gpsBtn.addEventListener("click", () => {
        if (!("geolocation" in navigator)) { status.textContent = "GPS is not available on this device."; return; }
        stopGps();
        gpsBtn.disabled = true;
        const started = Date.now();
        let best: Fix | null = null;
        status.textContent = "Finding your position… (up to 15 s; stand in the open if you can)";
        const finish = () => {
          stopGps();
          gpsBtn.disabled = false;
          if (!best) { status.textContent = "No GPS fix. Check that location is on and allowed for this app, or drag the pin."; return; }
          if (!inRegion(best.lat, best.lng)) { status.textContent = "The GPS position is outside the region this app covers. Drag the pin instead."; return; }
          place(best.lat, best.lng, "gps");
          map!.easeTo({ center: [best.lng, best.lat], zoom: 17 });
          accIn.value = String(clampAccuracy(best.accuracy));
          evIn.value = gpsEvidence(best.accuracy);
          status.textContent = `GPS fix ±${clampAccuracy(best.accuracy)} m. Drag the pin if it is not on the building.`;
        };
        watch = navigator.geolocation.watchPosition(
          (p) => {
            best = betterFix(best, { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, at: p.timestamp });
            if (best) status.textContent = `Best fix so far ±${clampAccuracy(best.accuracy)} m…`;
            if (gpsDone(best, started, Date.now())) finish();
          },
          (err) => {
            if (err.code === err.PERMISSION_DENIED) { stopGps(); gpsBtn.disabled = false; status.textContent = "Location permission was refused. Allow it in the phone's settings, or drag the pin."; }
          },
          { enableHighAccuracy: true, maximumAge: 0, timeout: GPS_WINDOW_MS },
        );
        timer = setTimeout(finish, GPS_WINDOW_MS);
      });
    },
    onSubmit: async (form, dlg) => {
      if (!pos) return "Use GPS or tap the map to place the pin first.";
      if (!inRegion(pos.lat, pos.lng)) return "The pin is outside the region this app covers.";
      const fd = new FormData(form);
      const a = Number(String(fd.get("accuracyM") ?? "").trim());
      if (!Number.isFinite(a) || a < 1 || a > 5000) return fieldError(dlg, "Accuracy: a number of metres from 1 to 5000.", "accuracyM");
      const evidence = String(fd.get("evidence") ?? "").trim();
      if (evidence.length < 3) return fieldError(dlg, "Say how the position was found (e.g. On-site GPS fix).", "evidence");
      await engine.add(ops.location(c.projectId, pos.lat, pos.lng, clampAccuracy(a), evidence, ctxOf(c)));
      saved("Location");
    },
  });
}

/* ---------- site contacts ---------- */

export function editContact(c: EditCtx, contactId: Ref | null) {
  const cur: StaffContact | undefined = contactId == null ? undefined : c.staff.contacts.find((x) => String(x.id) === String(contactId));
  const id = { role: nextId(), name: nextId(), des: nextId(), ph: nextId(), alt: nextId(), em: nextId(), notes: nextId(), pri: nextId() };
  openDialog({
    title: cur ? `Edit ${cur.name}` : "Add site contact",
    wide: true,
    body: `<div class="grid2">
        ${field("Role", `<select id="${id.role}" name="role">${options(CONTACT_ROLES.map((r) => ({ code: r.code, label: r.label })), cur?.role ?? "sales_manager")}</select>`, id.role)}
        ${field("Name", `<input id="${id.name}" name="name" maxlength="160" autocomplete="off" value="${esc(cur?.name ?? "")}" />`, id.name)}
        ${field("Designation", `<input id="${id.des}" name="designation" maxlength="160" value="${esc(cur?.designation ?? "")}" />`, id.des)}
        ${field("Phone", `<input id="${id.ph}" name="phone" type="tel" inputmode="tel" autocomplete="off" value="${esc(cur?.phone ?? "")}" />`, id.ph, "Phone or email is required.")}
        ${field("Alternate phone", `<input id="${id.alt}" name="altPhone" type="tel" inputmode="tel" autocomplete="off" value="${esc(cur?.altPhone ?? "")}" />`, id.alt)}
        ${field("Email", `<input id="${id.em}" name="email" type="email" inputmode="email" autocomplete="off" value="${esc(cur?.email ?? "")}" />`, id.em)}
      </div>
      ${field("Notes", `<textarea id="${id.notes}" name="notes" rows="2" maxlength="500">${esc(cur?.notes ?? "")}</textarea>`, id.notes)}
      <label class="check"><input id="${id.pri}" type="checkbox" name="isPrimary"${cur?.isPrimary ? " checked" : ""} /> Primary contact for this project</label>`,
    submit: "Save",
    onSubmit: async (form, dlg) => {
      const fd = new FormData(form);
      const s = (k: string) => String(fd.get(k) ?? "");
      const r = checkContactForm({ role: s("role"), name: s("name"), designation: s("designation"), phone: s("phone"), altPhone: s("altPhone"), email: s("email"), notes: s("notes"), isPrimary: fd.get("isPrimary") === "on" });
      if (!r.ok) return fieldError(dlg, r.error, r.field);
      await engine.add(cur ? ops.contactUpdate(c.projectId, cur.id, r.value, ctxOf(c)) : ops.contactAdd(c.projectId, r.value, ctxOf(c)));
      saved("Contact");
    },
  });
}

export async function deleteContact(c: EditCtx, contactId: Ref) {
  const cur = c.staff.contacts.find((x) => String(x.id) === String(contactId));
  if (!cur || !(await confirmDialog("Delete contact?", `Delete ${cur.name} from ${c.projectName}?`, "Delete", true))) return;
  await engine.add(ops.contactDelete(c.projectId, cur.id, ctxOf(c)));
  saved("Deletion");
}

/* ---------- photos & documents ---------- */

export function addMedia(c: EditCtx) {
  const id = { cam: nextId(), pick: nextId(), role: nextId(), title: nextId(), list: nextId() };
  let files: File[] = [];
  const roleSelect = (sel: string) => `<optgroup label="Photos">${options(PHOTO_ROLES.map((r) => ({ code: r.code, label: r.label })), sel)}</optgroup>
    <optgroup label="Videos">${options(VIDEO_ROLES.map((r) => ({ code: r.code, label: r.label })), sel)}</optgroup>
    <optgroup label="Documents">${options(DOC_ROLES.map((r) => ({ code: r.code, label: r.label })), sel)}</optgroup>`;
  openDialog({
    title: "Add photos or documents",
    wide: true,
    body: `<div class="file-btns">
        <label class="btn primary file-btn" for="${id.cam}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg>Take photo</label>
        <input id="${id.cam}" class="sr-only" type="file" accept="image/*" capture="environment" />
        <label class="btn ghost file-btn" for="${id.pick}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h6l2 2h8v11H4z" /></svg>Choose files</label>
        <input id="${id.pick}" class="sr-only" type="file" multiple accept="image/*,application/pdf,video/*" />
      </div>
      <ul id="${id.list}" class="file-list" aria-live="polite"><li class="muted">No file chosen yet. Images, PDFs and videos.</li></ul>
      <div class="grid2">
        ${field("Type", `<select id="${id.role}" name="role">${roleSelect("gallery")}</select>`, id.role)}
        ${field("Title (optional)", `<input id="${id.title}" name="title" maxlength="200" />`, id.title)}
      </div>
      <p class="hint">Files are kept on this device and uploaded when online. Rights: taken or obtained by our team ("owned").</p>`,
    submit: "Save",
    onOpen: (dlg) => {
      const list = dlg.querySelector<HTMLElement>(`#${id.list}`)!;
      const role = dlg.querySelector<HTMLSelectElement>(`#${id.role}`)!;
      const take = (input: HTMLInputElement, append: boolean) => {
        const picked = [...(input.files ?? [])];
        files = append ? [...files, ...picked] : picked;
        input.value = "";
        list.innerHTML = files.length
          ? files.map((f, i) => `<li><span class="fname">${esc(f.name || "photo.jpg")}</span><span class="muted small">${esc(fileKind(f.type, f.name) ?? "unsupported")} · ${formatBytes(f.size)}</span><button type="button" class="btn ghost sm" data-rm="${i}" aria-label="Remove ${esc(f.name)}">Remove</button></li>`).join("")
          : `<li class="muted">No file chosen yet.</li>`;
        const k = files[0] ? fileKind(files[0].type, files[0].name) : null;
        if (k && !roleFitsFile(role.value, k)) role.value = defaultRoleFor(k);
      };
      dlg.querySelector<HTMLInputElement>(`#${id.cam}`)!.addEventListener("change", (e) => take(e.target as HTMLInputElement, true));
      dlg.querySelector<HTMLInputElement>(`#${id.pick}`)!.addEventListener("change", (e) => take(e.target as HTMLInputElement, true));
      list.addEventListener("click", (e) => {
        const b = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-rm]");
        if (!b) return;
        files.splice(Number(b.dataset.rm), 1);
        const fake = { files: [] as File[], value: "" } as unknown as HTMLInputElement;
        take(fake, true);
      });
    },
    onSubmit: async (form) => {
      if (!files.length) return "Take a photo or choose at least one file.";
      const fd = new FormData(form);
      const role = String(fd.get("role") ?? "gallery");
      const title = String(fd.get("title") ?? "").trim() || null;
      for (const f of files) {
        const k = fileKind(f.type, f.name);
        if (!k) return `${f.name}: only images, PDFs and videos can be uploaded.`;
        if (f.size > MAX_UPLOAD_BYTES[k]) return `${f.name} is too large (${formatBytes(f.size)}; limit ${formatBytes(MAX_UPLOAD_BYTES[k])}).`;
        if (!roleFitsFile(role, k)) return `${f.name}: choose a ${k === "video" ? "video" : k === "pdf" ? "document" : "photo or document"} type for this file.`;
      }
      for (const f of files) {
        try {
          await engine.add(ops.mediaUpload(c.projectId, role, files.length > 1 && title ? `${title} (${f.name})`.slice(0, 200) : title, f, ctxOf(c)), f);
        } catch (e) {
          return `Could not store ${f.name} on this device (${(e as Error).message || "storage full?"}).`;
        }
      }
      toast(`${files.length} file${files.length > 1 ? "s" : ""} saved on this device. Upload starts when online.`);
    },
  });
}

/** For "Pending" previews of queued photos. */
export async function previewUrl(opId: string): Promise<string | null> {
  const b = await engine.blobFor(opId);
  return b && b.type.startsWith("image/") ? URL.createObjectURL(b) : null;
}

export { unitLabel };
