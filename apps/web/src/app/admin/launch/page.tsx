import type { Metadata } from "next";
import Link from "next/link";
import { Badge, PageHeader, SectionCard } from "@/components/admin/Page";
import { CheckCircle, WarningCircle } from "@/components/icons";
import { requireRole } from "@/lib/authz";
import { getLaunchChecklist, type LaunchItem } from "@/lib/launch";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Launch checklist" };

const GROUPS: { key: LaunchItem["group"]; title: string; description: string }[] = [
  { key: "operations", title: "Operations", description: "Staff access, lead delivery, background jobs and backups." },
  { key: "company", title: "Company & legal details", description: "Shown in the footer, Contact and Privacy pages. Fill them in Admin → Site content → Settings." },
  { key: "security", title: "Server security", description: "Settings for the live server." },
];

export default async function LaunchChecklistPage() {
  await requireRole("admin");
  const items = await getLaunchChecklist();
  const open = items.filter((i) => !i.done && i.critical).length;
  return (
    <div className="space-y-6" data-launch>
      <PageHeader
        title="Launch checklist"
        description="Everything that must be in place before staff and buyers rely on the app. It re-checks each time you open this page."
      />
      <p className="text-sm text-ink-2" data-launch-summary>
        {open === 0 ? "All required items are done." : `${open} required item${open === 1 ? "" : "s"} still open.`}
      </p>
      {GROUPS.map((g) => {
        const list = items.filter((i) => i.group === g.key);
        const pending = list.filter((i) => !i.done).length;
        return (
          <SectionCard
            key={g.key}
            id={g.key}
            title={g.title}
            description={g.description}
            aside={pending ? <Badge tone="indicative">{pending} open</Badge> : <Badge tone="verified">Complete</Badge>}
          >
            <ul className="divide-y divide-line">
              {list.map((c) => (
                <li key={c.id} className="flex items-start gap-3 py-3" data-check={c.id} data-done={c.done ? "1" : "0"}>
                  {c.done ? (
                    <CheckCircle size={20} weight="fill" className="mt-0.5 shrink-0 text-verified" aria-hidden />
                  ) : (
                    <WarningCircle size={20} weight="fill" className={`mt-0.5 shrink-0 ${c.critical ? "text-danger" : "text-indicative"}`} aria-hidden />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-ink">
                      {c.href ? <Link href={c.href} className="underline-offset-2 hover:underline">{c.label}</Link> : c.label}
                    </p>
                    {c.detail && <p className="mt-0.5 text-xs text-ink-2">{c.detail}</p>}
                  </div>
                  {c.done ? <Badge tone="verified">Done</Badge> : c.critical ? <Badge tone="danger">Required</Badge> : <Badge tone="indicative">Recommended</Badge>}
                </li>
              ))}
            </ul>
          </SectionCard>
        );
      })}
    </div>
  );
}
