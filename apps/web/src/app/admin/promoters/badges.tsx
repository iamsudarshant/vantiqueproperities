import { Badge, type BadgeTone } from "@/components/admin/Page";

const TYPE_LABEL: Record<string, string> = {
  company: "Company", llp: "LLP", partnership: "Partnership", proprietorship: "Proprietorship", individual: "Individual",
  government: "Government", trust: "Trust", society: "Society", other: "Other",
};

export function TypeBadge({ type }: { type: string | null }) {
  if (!type) return <span className="text-xs text-ink-3" title="Not clear from the registered name">Unknown</span>;
  return <Badge tone={type === "company" || type === "llp" ? "accent" : "neutral"}>{TYPE_LABEL[type] ?? type}</Badge>;
}

const REGISTRY: Record<string, { tone: BadgeTone; label: string; title: string }> = {
  pending: { tone: "neutral", label: "Registry pending", title: "No CIN/LLPIN on file yet" },
  done: { tone: "verified", label: "Registry done", title: "CIN/LLPIN on file" },
  not_found: { tone: "indicative", label: "Not found", title: "No registry record was found" },
  not_applicable: { tone: "neutral", label: "Not applicable", title: "Individuals, firms, societies, trusts and authorities have no CIN/LLPIN" },
  blocked: { tone: "danger", label: "Blocked", title: "Source blocked (CAPTCHA or no licensed access); manual entry needed" },
};

export function RegistryBadge({ status }: { status: string }) {
  const r = REGISTRY[status] ?? REGISTRY.pending;
  return <Badge tone={r.tone} title={r.title}>{r.label}</Badge>;
}
