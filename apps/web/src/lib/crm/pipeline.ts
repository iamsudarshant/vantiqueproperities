/**
 * Sales pipeline rules (spec §6, owner decision 5). Pure module: no DB access, unit-tested in pipeline.test.ts and
 * shared by the server (lib/crm/leads.ts validates every move) and the Kanban board (to grey out drop targets).
 *
 * Active stages, in order: New lead → Contacted → Follow-up → Site visit → Negotiation / offer → Documentation & closing.
 * Terminal / parked outcomes: Won, Lost, On hold.
 *
 * Transitions:
 *  - forward moves may skip stages; moving back is allowed by exactly one stage;
 *  - Lost and On hold are reachable from any active stage; Won from any active stage (a forward skip);
 *  - On hold resumes into any active stage (or Won);
 *  - only admins reopen a Won or Lost lead (to any stage).
 */
import type { Role } from "../auth";

export const ACTIVE_STAGES = ["new_lead", "contacted", "follow_up", "site_visit", "negotiation", "closing"] as const;
export const OUTCOME_STAGES = ["won", "lost", "on_hold"] as const;
export const STAGES = [...ACTIVE_STAGES, ...OUTCOME_STAGES] as const;
export type Stage = (typeof STAGES)[number];
export type ActiveStage = (typeof ACTIVE_STAGES)[number];

export const STAGE_LABEL: Record<Stage, string> = {
  new_lead: "New lead",
  contacted: "Contacted",
  follow_up: "Follow-up",
  site_visit: "Site visit scheduled",
  negotiation: "Negotiation / offer",
  closing: "Documentation & closing",
  won: "Won / closed",
  lost: "Lost",
  on_hold: "On hold",
};

/** Legacy enquiries.status values (still written, kept in sync from the stage). */
export const ENQUIRY_STATUSES = ["new", "contacted", "qualified", "visit", "won", "lost", "spam"] as const;
export type EnquiryStatus = (typeof ENQUIRY_STATUSES)[number];

export const PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const LEAD_SOURCES = ["website", "contact_form", "walk_in", "phone", "whatsapp", "referral", "partner", "campaign", "other"] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];
export const LEAD_SOURCE_LABEL: Record<LeadSource, string> = {
  website: "Website enquiry", contact_form: "Contact form", walk_in: "Walk-in", phone: "Phone call", whatsapp: "WhatsApp",
  referral: "Referral", partner: "Channel partner", campaign: "Campaign", other: "Other",
};
export function sourceLabel(s: string | null | undefined): string {
  return s ? LEAD_SOURCE_LABEL[s as LeadSource] ?? s.replace(/_/g, " ") : "Unknown";
}

export function isStage(v: unknown): v is Stage {
  return typeof v === "string" && (STAGES as readonly string[]).includes(v);
}
export function isActiveStage(v: unknown): v is ActiveStage {
  return typeof v === "string" && (ACTIVE_STAGES as readonly string[]).includes(v);
}

/**
 * enquiries.status for a stage. Follow-up, negotiation and closing map to "qualified"; on hold to "contacted".
 * A lead already flagged "spam" stays "spam" while it is Lost (spam is a status-only flag).
 */
export function statusForStage(stage: Stage, currentStatus?: string | null): EnquiryStatus {
  switch (stage) {
    case "new_lead": return "new";
    case "contacted": return "contacted";
    case "follow_up":
    case "negotiation":
    case "closing": return "qualified";
    case "site_visit": return "visit";
    case "won": return "won";
    case "lost": return currentStatus === "spam" ? "spam" : "lost";
    case "on_hold": return "contacted";
  }
}

/** The stage a legacy status maps to (the 032 backfill rule). */
export function stageForStatus(status: string): Stage {
  switch (status) {
    case "new": return "new_lead";
    case "contacted": return "contacted";
    case "qualified": return "follow_up";
    case "visit": return "site_visit";
    case "won": return "won";
    default: return "lost";
  }
}

export type TransitionCheck = { ok: true } | { ok: false; reason: string };

/** Validates a stage change for a role. The server calls this inside the row lock; the board uses it for hints. */
export function checkTransition(from: Stage, to: Stage, role: Role): TransitionCheck {
  if (!isStage(from) || !isStage(to)) return { ok: false, reason: "Unknown stage." };
  if (role === "user") return { ok: false, reason: "Not authorised." };
  if (from === to) return { ok: false, reason: `The lead is already in ${STAGE_LABEL[to]}.` };
  if (from === "won" || from === "lost") {
    return role === "admin" ? { ok: true } : { ok: false, reason: `Only an administrator can reopen a ${from === "won" ? "won" : "lost"} lead.` };
  }
  if (to === "lost" || to === "on_hold" || to === "won") return { ok: true };
  if (from === "on_hold") return { ok: true }; // resume into any active stage
  const a = ACTIVE_STAGES.indexOf(from as ActiveStage);
  const b = ACTIVE_STAGES.indexOf(to as ActiveStage);
  if (b > a) return { ok: true };
  if (b === a - 1) return { ok: true };
  return { ok: false, reason: `A lead can move back only one stage (from ${STAGE_LABEL[from]} to ${STAGE_LABEL[ACTIVE_STAGES[a - 1]]}).` };
}

/** Stages a lead in `from` may move to, in display order. */
export function allowedTargets(from: Stage, role: Role): Stage[] {
  return STAGES.filter((s) => checkTransition(from, s, role).ok);
}

/** Whole days since `since` (ISO "YYYY-MM-DD HH:MM:SS" UTC, as mysql2 returns with dateStrings); null when unknown. */
export function daysSince(since: string | null | undefined, now: Date = new Date()): number | null {
  if (!since) return null;
  const t = Date.parse(since.includes("T") ? since : `${since.replace(" ", "T")}Z`);
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((now.getTime() - t) / 86_400_000));
}
