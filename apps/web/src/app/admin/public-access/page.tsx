import type { Metadata } from "next";
import Link from "next/link";
import { LockKey } from "@phosphor-icons/react/dist/ssr";
import { Badge, PageHeader, SectionCard } from "@/components/admin/Page";
import { PublicAccessControls } from "@/components/admin/PublicAccessControls";
import { getGlobalAccess, listAccessRules, PUBLIC_ACCESS_REGISTRY, type AccessItem, type AccessKey } from "@/lib/access";
import { requireRole } from "@/lib/authz";
import { query } from "@/lib/db";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Public access", robots: { index: false } };

const ITEMS = PUBLIC_ACCESS_REGISTRY as readonly AccessItem[];
const SECTIONS = ITEMS.filter((i) => i.kind === "section");
const FIXED = ITEMS.filter((i) => i.kind === "field" && !i.section);

const stateBadge = (pub: boolean) => <Badge tone={pub ? "verified" : "neutral"}>{pub ? "Public" : "Locked"}</Badge>;

type RuleInfo = { updatedAt: string | null; updatedBy: string | null };

function Row({ item, nested, rule, isPublic }: { item: AccessItem; nested?: boolean; rule: RuleInfo | undefined; isPublic: boolean }) {
  return (
    <li className={`flex flex-col gap-3 py-3 sm:flex-row sm:items-start sm:justify-between ${nested ? "pl-4" : ""}`} data-access-item={item.key}>
      <div className="min-w-0 text-sm">
        <p className="flex flex-wrap items-center gap-2">
          <span className={nested ? "text-ink" : "font-semibold text-ink"}>{item.label}</span>
          <span data-access-state={isPublic ? "public" : "locked"}>{stateBadge(isPublic)}</span>
          {item.sensitive && <Badge tone="indicative">Sensitive</Badge>}
        </p>
        {item.hint && <p className="mt-0.5 text-xs text-ink-2">{item.hint}</p>}
        <p className="mt-0.5 text-xs text-ink-3">
          Default: {item.defaultPublic ? "public" : "locked"}
          {rule ? ` · set ${rule.updatedAt ?? ""}${rule.updatedBy ? ` by ${rule.updatedBy}` : ""}` : " · using the default"}
        </p>
      </div>
      {item.lockable ? (
        <PublicAccessControls scope="global" itemKey={item.key} label={item.label} isPublic={isPublic} hasRule={!!rule} sensitive={item.sensitive} resetLabel="Reset to default" />
      ) : (
        <Badge>{item.defaultPublic ? "Fixed: always public" : "Fixed: team only"}</Badge>
      )}
    </li>
  );
}

/**
 * Admin → Public access (owner request 2026-11-23, plan §6 F11): what public visitors (anonymous and signed-in buyers)
 * see on the project page, per section and per field. Staff always see everything. Per-project overrides are set on
 * each project's admin page. Admin only; every change is audited (access.rule.set / access.rule.reset).
 */
export default async function PublicAccessPage() {
  await requireRole("admin");
  const [rules, effective, overrideRows] = await Promise.all([
    listAccessRules(null),
    getGlobalAccess(),
    query<{ project_id: number; name: string; n: number }>(
      `SELECT r.project_id, p.name, COUNT(*) n FROM public_access_rules r JOIN projects p ON p.id = r.project_id
        WHERE r.is_public IS NOT NULL GROUP BY r.project_id, p.name ORDER BY p.name LIMIT 200`,
    ).catch(() => []),
  ]);
  const rule = new Map(rules.map((r) => [r.key, r]));
  const props = (item: AccessItem) => ({ item, rule: rule.get(item.key as AccessKey), isPublic: effective[item.key as AccessKey] });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Public access"
        description="Choose what public visitors (signed out, or signed in as buyers) see on project pages and on every map, list, search and compare view. Agents, editors and admins always see everything. A locked section or field is never sent to the browser: it shows a “Locked — sign in” placeholder."
      >
        <p className="mt-2 flex items-center gap-1.5 text-sm text-ink-2">
          <LockKey size={16} aria-hidden className="shrink-0 text-ink-3" />
          Global settings apply to every project. Override them for one project under Projects → the project → Public access.
        </p>
      </PageHeader>

      <SectionCard id="sections" title="Sections and fields" description="Each section expands to its fields. A field governs that value everywhere on the page; a locked section hides its whole card.">
        <ul className="divide-y divide-line" aria-label="Project-page sections">
          {SECTIONS.map((s) => {
            const fields = ITEMS.filter((i) => i.kind === "field" && i.section === s.key);
            return (
              <li key={s.key}>
                <ul><Row {...props(s)} /></ul>
                {fields.length > 0 && (
                  <details className="mb-3 rounded-md border border-line bg-surface-2/60 px-3" data-access-fields={s.key}>
                    <summary className="tap cursor-pointer py-2 text-sm font-medium text-ink">Fields in {s.label} ({fields.length})</summary>
                    <ul className="divide-y divide-line border-t border-line">
                      {fields.map((f) => <Row key={f.key} {...props(f)} nested />)}
                    </ul>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      </SectionCard>

      <SectionCard id="fixed" title="Always team only" description="These never reach public visitors, whatever the settings above (pending-review records, the manual-review list, internal review states and source-file links).">
        <ul className="divide-y divide-line">{FIXED.map((f) => <Row key={f.key} {...props(f)} />)}</ul>
      </SectionCard>

      <SectionCard id="overrides" title="Projects with overrides">
        {overrideRows.length === 0 ? (
          <p className="text-sm text-ink-2">No project overrides the global settings.</p>
        ) : (
          <ul className="divide-y divide-line text-sm">
            {overrideRows.map((o) => (
              <li key={o.project_id} className="flex items-center justify-between gap-3 py-2">
                <Link href={`/admin/projects/${o.project_id}#public-access`} className="font-medium text-accent underline">{o.name}</Link>
                <span className="tabular-nums text-ink-2">{o.n} override{Number(o.n) === 1 ? "" : "s"}</span>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
    </div>
  );
}
