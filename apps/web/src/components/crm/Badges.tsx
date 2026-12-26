/**
 * CRM badges (server- and client-safe). Text + colour, never colour alone (design-system MASTER.md).
 */
import { Badge, type BadgeTone } from "@/components/admin/Page";
import { STAGE_LABEL, isStage } from "@/lib/crm/pipeline";
import { optionLabel } from "@/lib/crm/options";

const STAGE_TONE: Record<string, BadgeTone> = {
  new_lead: "accent", contacted: "info", follow_up: "info", site_visit: "indicative", negotiation: "indicative",
  closing: "indicative", won: "verified", lost: "neutral", on_hold: "neutral",
};

export function StageBadge({ stage, spam }: { stage: string; spam?: boolean }) {
  if (spam) return <Badge tone="danger">Spam</Badge>;
  return <Badge tone={STAGE_TONE[stage] ?? "neutral"}>{isStage(stage) ? STAGE_LABEL[stage] : stage}</Badge>;
}

const PRIORITY_TONE: Record<string, BadgeTone> = { low: "neutral", normal: "neutral", high: "indicative", urgent: "danger" };

/** Priority; "normal" is hidden unless `showNormal` (it is the default and would be noise on every card). */
export function PriorityBadge({ priority, showNormal = false }: { priority: string; showNormal?: boolean }) {
  if (priority === "normal" && !showNormal) return null;
  return <Badge tone={PRIORITY_TONE[priority] ?? "neutral"}>{optionLabel(priority)} priority</Badge>;
}

const STATUS_TONE: Record<string, BadgeTone> = {
  pending: "accent", done: "verified", missed: "danger", cancelled: "neutral",
  scheduled: "accent", completed: "verified", rescheduled: "neutral", no_show: "danger",
  discussing: "info", offered: "accent", countered: "indicative", accepted: "verified", rejected: "danger", withdrawn: "neutral",
  not_started: "neutral", in_progress: "indicative", not_applicable: "neutral", verified: "verified", issues: "danger",
  required: "neutral", requested: "info", submitted: "indicative", waived: "neutral",
};

/** Status of a follow-up, visit, offer, closing step or document. */
export function CrmStatusBadge({ status }: { status: string }) {
  return <Badge tone={STATUS_TONE[status] ?? "neutral"}>{optionLabel(status)}</Badge>;
}
