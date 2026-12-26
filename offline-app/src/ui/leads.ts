/**
 * Walk-in leads: "My leads" (cached from GET /api/offline/leads), new lead form, contact log and follow-ups.
 * Leads created offline are shown at once and referenced by later ops as "op:<opId>".
 */
import { canEdit, checkLeadForm, optionLabel, seesAllLeads, whatsappHref } from "../core/domain.ts";
import { ago, localDateTimeToIso } from "../core/format.ts";
import * as engine from "../sync/engine.ts";
import * as ops from "../sync/ops.ts";
import { overlayLeads, type LeadActivity } from "../sync/queue-core.ts";
import { session } from "../sync/session.ts";
import type { Lead } from "../sync/types.ts";
import { esc, field, fieldError, nextId, openDialog, options, toast } from "./dom.ts";

export type LeadDeps = {
  projectName: (id: number) => string | null;
  searchProjects: (q: string) => { id: number; name: string; area: string }[];
  openProject: (id: number) => void;
  signIn: () => void;
};

const STAGE_LABEL: Record<string, string> = { new: "New", contacted: "Contacted", qualified: "Qualified", site_visit: "Site visit", negotiation: "Negotiation", won: "Won", lost: "Lost" };
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—");
const badge = (l: { pending?: boolean; problem?: boolean }) =>
  l.problem ? `<span class="badge err">Sync problem</span>` : l.pending ? `<span class="badge pend">Pending sync</span>` : "";

let filter = "";

export function renderLeads(root: HTMLElement, deps: LeadDeps) {
  const s = session();
  if (!s) {
    root.innerHTML = `<div class="empty"><h2>Leads</h2><p>Sign in to see your leads and add walk-in leads.</p><button type="button" class="btn primary" data-act="signin">Sign in</button></div>`;
    root.querySelector("[data-act=signin]")!.addEventListener("click", deps.signIn);
    return;
  }
  const cache = engine.leads();
  const { leads, activity } = overlayLeads(cache?.leads ?? [], engine.items(), deps.projectName);
  const f = filter.trim().toLowerCase();
  const shown = f ? leads.filter((l) => [l.name, l.phone, l.email, l.projectName].filter(Boolean).join(" ").toLowerCase().includes(f)) : leads;
  const scope = seesAllLeads(s.user.role) ? "All open leads" : "My leads";
  root.innerHTML = `<div class="leads-head">
      <div><h2>${scope}</h2><p class="muted small">${cache ? `Updated ${esc(ago(cache.fetchedAt, Date.now()))}` : "Not downloaded yet: sync while online."} · ${leads.length} lead${leads.length === 1 ? "" : "s"}</p></div>
      ${canEdit(s.user.role) ? `<button type="button" class="btn primary" data-act="new">+ Walk-in lead</button>` : ""}
    </div>
    <label class="search light"><span class="sr-only">Search leads</span>
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></svg>
      <input id="lead-q" type="search" placeholder="Name, phone or project" value="${esc(filter)}" autocomplete="off" /></label>
    <ul class="lead-list">${shown.map((l) => leadCard(l, activity.get(String(l.id)) ?? [])).join("") || `<li class="empty small">No leads${f ? " match" : " yet"}.</li>`}</ul>`;
  root.querySelector("[data-act=new]")?.addEventListener("click", () => newLead(deps, null));
  const q = root.querySelector<HTMLInputElement>("#lead-q")!;
  q.addEventListener("input", () => {
    filter = q.value;
    const pos = q.selectionStart;
    renderLeads(root, deps);
    const nq = root.querySelector<HTMLInputElement>("#lead-q")!;
    nq.focus();
    if (pos != null) nq.setSelectionRange(pos, pos);
  });
  root.querySelectorAll<HTMLButtonElement>("[data-lead]").forEach((b) =>
    b.addEventListener("click", () => {
      const l = leads.find((x) => String(x.id) === b.dataset.lead);
      if (l) leadDialog(l, activity.get(String(l.id)) ?? [], deps);
    }));
}

function leadCard(l: Lead, act: LeadActivity[]): string {
  const wa = whatsappHref(l.phone);
  return `<li class="lead">
    <button type="button" class="lead-main" data-lead="${esc(l.id)}">
      <span class="lead-top"><span class="name">${esc(l.name)}</span>${badge(l)}<span class="badge">${esc(STAGE_LABEL[l.stage] ?? optionLabel(l.stage))}</span></span>
      <span class="muted small">${esc(l.projectName ?? "No project")} · created ${esc(when(l.createdAt))}</span>
      <span class="small">Next follow-up: <strong>${esc(when(l.nextFollowUpAt))}</strong> · Last contact: ${esc(when(l.lastContactAt))}${act.length ? ` · <em>${act.length} pending</em>` : ""}</span>
    </button>
    <span class="lead-links">
      ${l.phone ? `<a class="btn ghost sm" href="tel:${esc(l.phone)}" aria-label="Call ${esc(l.name)}">Call</a>` : ""}
      ${wa ? `<a class="btn ghost sm" href="${esc(wa)}" target="_blank" rel="noopener" aria-label="WhatsApp ${esc(l.name)}">WhatsApp</a>` : ""}
    </span>
  </li>`;
}

function projectPicker(id: string, deps: LeadDeps, preset: number | null): string {
  return `<div class="picker" data-picker>
    <input type="hidden" name="projectId" value="${preset ?? ""}" />
    <input id="${id}" type="search" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}-list" autocomplete="off"
      placeholder="Search project (optional)" value="${esc(preset ? (deps.projectName(preset) ?? "") : "")}" />
    <ul id="${id}-list" class="picker-list" role="listbox" hidden></ul>
  </div>`;
}
function bindPicker(root: HTMLElement, deps: LeadDeps) {
  const box = root.querySelector<HTMLElement>("[data-picker]");
  if (!box) return;
  const hidden = box.querySelector<HTMLInputElement>("input[type=hidden]")!;
  const input = box.querySelector<HTMLInputElement>("input[type=search]")!;
  const list = box.querySelector<HTMLUListElement>("ul")!;
  const close = () => { list.hidden = true; input.setAttribute("aria-expanded", "false"); };
  input.addEventListener("input", () => {
    hidden.value = "";
    const q = input.value.trim();
    if (q.length < 2) return close();
    const hits = deps.searchProjects(q).slice(0, 8);
    list.innerHTML = hits.length ? hits.map((h) => `<li role="option" tabindex="-1" data-id="${h.id}" aria-selected="false"><strong>${esc(h.name)}</strong><span class="muted small">${esc(h.area)}</span></li>`).join("") : `<li class="muted small">No match</li>`;
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" && !list.hidden) { e.preventDefault(); list.querySelector<HTMLElement>("[data-id]")?.focus(); }
    if (e.key === "Escape" && !list.hidden) { e.stopPropagation(); e.preventDefault(); close(); }
  });
  const pick = (li: HTMLElement) => {
    hidden.value = li.dataset.id!;
    input.value = li.querySelector("strong")!.textContent ?? "";
    close();
    input.focus();
  };
  list.addEventListener("click", (e) => { const li = (e.target as HTMLElement).closest<HTMLElement>("[data-id]"); if (li) pick(li); });
  list.addEventListener("keydown", (e) => {
    const li = (e.target as HTMLElement).closest<HTMLElement>("[data-id]");
    if (!li) return;
    if (e.key === "Enter") { e.preventDefault(); pick(li); }
    if (e.key === "ArrowDown") { e.preventDefault(); (li.nextElementSibling as HTMLElement | null)?.focus(); }
    if (e.key === "ArrowUp") { e.preventDefault(); ((li.previousElementSibling as HTMLElement | null) ?? input).focus(); }
  });
}

export function newLead(deps: LeadDeps, projectId: number | null) {
  const s = session();
  if (!s) return deps.signIn();
  const o = engine.leadOptions();
  const id = { name: nextId(), ph: nextId(), em: nextId(), pr: nextId(), bb: nextId(), et: nextId(), notes: nextId() };
  openDialog({
    title: "New walk-in lead",
    wide: true,
    body: `<div class="grid2">
      ${field("Name", `<input id="${id.name}" name="name" maxlength="200" autocomplete="off" />`, id.name)}
      ${field("Mobile", `<input id="${id.ph}" name="phone" type="tel" inputmode="tel" autocomplete="off" />`, id.ph)}
      ${field("Email (optional)", `<input id="${id.em}" name="email" type="email" inputmode="email" autocomplete="off" />`, id.em)}
      ${field("Project (optional)", projectPicker(id.pr, deps, projectId), id.pr)}
      ${field("Budget", `<select id="${id.bb}" name="budgetBand"><option value="">Not known</option>${options(o.budgetBands, null, optionLabel)}</select>`, id.bb)}
      ${field("Enquiry", `<select id="${id.et}" name="enquiryType">${options(o.enquiryTypes, "site_visit", optionLabel)}</select>`, id.et)}
    </div>
    ${field("Notes", `<textarea id="${id.notes}" name="notes" rows="3" maxlength="1000"></textarea>`, id.notes)}`,
    submit: "Save lead",
    onOpen: (dlg) => bindPicker(dlg, deps),
    onSubmit: async (form, dlg) => {
      const fd = new FormData(form);
      const g = (k: string) => String(fd.get(k) ?? "");
      const pickerText = dlg.querySelector<HTMLInputElement>(`#${id.pr}`)!.value.trim();
      if (pickerText && !g("projectId")) return fieldError(dlg, "Choose the project from the list, or clear the project field.", undefined);
      const r = checkLeadForm({ name: g("name"), phone: g("phone"), email: g("email"), projectId: g("projectId"), budgetBand: g("budgetBand"), enquiryType: g("enquiryType"), notes: g("notes") }, o);
      if (!r.ok) return fieldError(dlg, r.error, r.field);
      await engine.add(ops.leadCreate(r.value, { userId: s.user.id }));
      toast("Lead saved on this device. It will sync when online.");
    },
  });
}

function leadDialog(l: Lead, act: LeadActivity[], deps: LeadDeps) {
  const s = session();
  const o = engine.leadOptions();
  const wa = whatsappHref(l.phone);
  const id = { m: nextId(), out: nextId(), at: nextId(), n1: nextId(), due: nextId(), ft: nextId(), n2: nextId() };
  const nowLocal = () => {
    const d = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000);
    return d.toISOString().slice(0, 16);
  };
  const tomorrow = () => {
    const d = new Date(Date.now() + 86_400_000 - new Date().getTimezoneOffset() * 60_000);
    return `${d.toISOString().slice(0, 10)}T10:00`;
  };
  const actList = act.length
    ? `<ul class="act">${act.map((a) => `<li>${a.type === "lead.contact" ? `Contact (${esc(optionLabel(String(a.data.method)))} · ${esc(optionLabel(String(a.data.outcome)))}) ${esc(when(String(a.data.contactedAt)))}` : `Follow-up (${esc(optionLabel(String(a.data.type)))}) due ${esc(when(String(a.data.dueAt)))}`}${a.data.notes ? ` · ${esc(a.data.notes)}` : ""} ${badge(a)}</li>`).join("")}</ul>`
    : "";
  const dlg = openDialog({
    title: l.name,
    wide: true,
    body: `<div class="lead-info">
        ${badge(l)} <span class="badge">${esc(STAGE_LABEL[l.stage] ?? optionLabel(l.stage))}</span>
        <p>${l.phone ? `<a href="tel:${esc(l.phone)}">${esc(l.phone)}</a>` : "No phone"}${wa ? ` · <a href="${esc(wa)}" target="_blank" rel="noopener">WhatsApp</a>` : ""}${l.email ? ` · <a href="mailto:${esc(l.email)}">${esc(l.email)}</a>` : ""}</p>
        <p class="small">Project: ${l.projectId ? `<button type="button" class="link" data-open="${l.projectId}">${esc(l.projectName ?? deps.projectName(l.projectId) ?? `#${l.projectId}`)}</button>` : "—"}</p>
        <p class="small muted">Next follow-up ${esc(when(l.nextFollowUpAt))} · last contact ${esc(when(l.lastContactAt))}${l.budgetBand ? ` · budget ${esc(l.budgetBand)}` : ""}</p>
        ${l.notes ? `<p class="small">${esc(l.notes)}</p>` : ""}
        ${actList ? `<h3 class="sub">Waiting to sync</h3>${actList}` : ""}
      </div>
      ${s && canEdit(s.user.role) ? `
      <fieldset class="box"><legend>Log a contact</legend>
        <div class="grid3">
          ${field("Method", `<select id="${id.m}" name="method">${options(o.contactMethods, "call", optionLabel)}</select>`, id.m)}
          ${field("Outcome", `<select id="${id.out}" name="outcome">${options(o.contactOutcomes, "reached", optionLabel)}</select>`, id.out)}
          ${field("When", `<input id="${id.at}" name="contactedAt" type="datetime-local" value="${nowLocal()}" />`, id.at)}
        </div>
        ${field("Notes", `<textarea id="${id.n1}" name="contactNotes" rows="2" maxlength="1000"></textarea>`, id.n1)}
        <button type="button" class="btn primary" data-act="log">Save contact</button>
      </fieldset>
      <fieldset class="box"><legend>Add a follow-up</legend>
        <div class="grid2">
          ${field("Due", `<input id="${id.due}" name="dueAt" type="datetime-local" value="${tomorrow()}" />`, id.due)}
          ${field("Type", `<select id="${id.ft}" name="fuType">${options(o.followUpTypes, "call", optionLabel)}</select>`, id.ft)}
        </div>
        ${field("Notes", `<textarea id="${id.n2}" name="fuNotes" rows="2" maxlength="1000"></textarea>`, id.n2)}
        <button type="button" class="btn primary" data-act="fu">Save follow-up</button>
      </fieldset>` : ""}`,
  });
  const err = dlg.querySelector<HTMLElement>(".dlg-err")!;
  const val = (n: string) => dlg.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`[name="${n}"]`)!.value;
  dlg.querySelector("[data-open]")?.addEventListener("click", (e) => {
    const pid = Number((e.currentTarget as HTMLElement).dataset.open);
    dlg.querySelector<HTMLButtonElement>(".dlg-x")!.click();
    setTimeout(() => deps.openProject(pid), 50);
  });
  dlg.querySelector("[data-act=log]")?.addEventListener("click", async () => {
    const at = localDateTimeToIso(val("contactedAt"));
    if (!at) { err.textContent = "Enter when you contacted the buyer."; return; }
    await engine.add(ops.leadContact(l.id, at, val("method"), val("outcome"), val("contactNotes").trim() || null, { userId: s!.user.id }, l.projectId));
    toast("Contact logged. It will sync when online.");
    dlg.querySelector<HTMLButtonElement>(".dlg-x")!.click();
  });
  dlg.querySelector("[data-act=fu]")?.addEventListener("click", async () => {
    const due = localDateTimeToIso(val("dueAt"));
    if (!due) { err.textContent = "Enter when the follow-up is due."; return; }
    await engine.add(ops.followupAdd(l.id, due, val("fuType"), val("fuNotes").trim() || null, { userId: s!.user.id }, l.projectId));
    toast("Follow-up added. It will sync when online.");
    dlg.querySelector<HTMLButtonElement>(".dlg-x")!.click();
  });
}
