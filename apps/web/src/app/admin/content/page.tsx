import type { Metadata } from "next";
import Link from "next/link";
import { Badge, PageHeader, SectionCard } from "@/components/admin/Page";
import { ArrowRight, Briefcase, CheckCircle, Gavel, Newspaper, WarningCircle } from "@/components/icons";
import { requireRole } from "@/lib/authz";
import { query } from "@/lib/db";
import { getGoLiveChecklist } from "@/lib/content/settings";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Site content" };

export default async function ContentHub() {
  await requireRole("editor");
  const [checklist, [counts]] = await Promise.all([
    getGoLiveChecklist(),
    query<{ drafts: number; published: number; open_roles: number }>(
      `SELECT (SELECT COUNT(*) FROM blog_posts WHERE status = 'draft') drafts, (SELECT COUNT(*) FROM blog_posts WHERE status = 'published') published,
              (SELECT COUNT(*) FROM career_openings WHERE status = 'open') open_roles`,
    ),
  ]);
  const pending = checklist.filter((c) => !c.done);
  const cards = [
    { href: "/admin/content/settings", title: "Company & legal settings", text: "Legal name, address, contacts, grievance officer, registrations, social links and legal-page dates.", icon: Gavel },
    { href: "/admin/content/blog", title: "Blog", text: `${Number(counts.published)} published · ${Number(counts.drafts)} draft${Number(counts.drafts) === 1 ? "" : "s"}`, icon: Newspaper },
    { href: "/admin/content/careers", title: "Careers", text: `${Number(counts.open_roles)} open role${Number(counts.open_roles) === 1 ? "" : "s"}`, icon: Briefcase },
  ];
  return (
    <div className="space-y-6">
      <PageHeader
        title="Site content"
        description="Company details, legal pages, blog and careers. Public pages: About, Contact, FAQ, Privacy, Terms, Disclaimer, Careers and Blog."
      />

      <SectionCard
        id="go-live"
        title="Go-live checklist"
        description="Items marked “needed before go-live” must be completed before the site is launched."
        aside={pending.length ? <Badge tone="indicative">{pending.length} needed</Badge> : <Badge tone="verified">Complete</Badge>}
      >
        <p className="rounded-md border-l-2 border-indicative bg-indicative-soft px-3 py-2 text-sm text-indicative-strong" data-lawyer-note>
          <strong>Legal review required:</strong> the Privacy policy, Terms of use and Disclaimer were drafted from what the site does in
          code. They are not legal advice and must be reviewed by your lawyer before go-live.
        </p>
        <ul className="divide-y divide-line" data-checklist>
          {checklist.map((c) => (
            <li key={c.id} className="flex items-start gap-3 py-3" data-check={c.id} data-done={c.done ? "1" : "0"}>
              {c.done ? <CheckCircle size={20} weight="fill" className="mt-0.5 shrink-0 text-verified" aria-hidden /> : <WarningCircle size={20} weight="fill" className="mt-0.5 shrink-0 text-indicative" aria-hidden />}
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-ink">
                  {c.href ? <Link href={c.href} className="underline-offset-2 hover:underline">{c.label}</Link> : c.label}
                </p>
                {c.detail && <p className="mt-0.5 text-xs text-ink-2">{c.detail}</p>}
              </div>
              {c.done ? <Badge tone="verified">Done</Badge> : <Badge tone="indicative">Needed before go-live</Badge>}
            </li>
          ))}
        </ul>
      </SectionCard>

      <ul className="grid gap-4 md:grid-cols-3">
        {cards.map((c) => (
          <li key={c.href} className="relative rounded-lg border border-line bg-surface p-5 shadow-xs transition-shadow hover:shadow-sm">
            <c.icon size={24} className="text-accent" aria-hidden />
            <h2 className="mt-2 font-display text-lg font-semibold text-ink">
              <Link href={c.href} className="after:absolute after:inset-0 after:content-[''] hover:underline">{c.title}</Link>
            </h2>
            <p className="mt-1 text-sm text-ink-2">{c.text}</p>
            <ArrowRight size={16} className="absolute right-4 top-5 text-ink-3" aria-hidden />
          </li>
        ))}
      </ul>
    </div>
  );
}
