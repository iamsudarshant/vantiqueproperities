import type { Metadata } from "next";
import Link from "next/link";
import { ContentPage } from "@/components/content/ContentPage";
import { Markdown } from "@/components/content/Markdown";
import { Briefcase, MapPin } from "@/components/icons";
import { EMPLOYMENT_LABEL } from "@/lib/content/content-schema";
import { getSiteSettings } from "@/lib/content/settings";
import { listOpenRoles, type Career } from "@/lib/content/store";
import { pageMeta } from "@/lib/seo/page-meta";

export const dynamic = "force-dynamic";

const DESCRIPTION = "Open roles at Vantique Properties.";

export const metadata: Metadata = pageMeta({
  title: "Careers",
  description: DESCRIPTION,
  alternates: { canonical: "/careers" },
  openGraph: { title: "Careers · Vantique Properties", description: DESCRIPTION, url: "/careers", type: "website" },
});

export default async function CareersPage() {
  const [s, roles] = await Promise.all([getSiteSettings(), listOpenRoles().catch((): Career[] => [])]);
  const email = s.careers_email;
  return (
    <ContentPage crumbs={[{ label: "Home", href: "/" }, { label: "Careers" }]} eyebrow="Careers" title="Work with us" description={DESCRIPTION}>
      {roles.length === 0 ? (
        <section className="rounded-lg border border-dashed border-line-strong bg-surface p-6 text-center" data-no-roles>
          <Briefcase size={24} className="mx-auto text-ink-3" aria-hidden />
          <h2 className="mt-2 font-display text-xl font-semibold text-ink">No open roles right now</h2>
          {email && (
            <p className="mt-2 text-sm text-ink-2">
              You are welcome to send your CV to{" "}
              <a href={`mailto:${email}`} className="font-medium text-accent underline underline-offset-2 hover:text-accent-strong">{email}</a>.
            </p>
          )}
        </section>
      ) : (
        <>
          <ul className="space-y-6" aria-label="Open roles">
            {roles.map((r) => (
              <li key={r.id} id={`role-${r.id}`} className="scroll-mt-24 rounded-lg border border-line bg-surface p-5 shadow-xs md:p-6" data-role>
                <h2 className="font-display text-xl font-semibold text-ink">{r.title}</h2>
                <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-2">
                  <span className="inline-flex items-center gap-1.5"><Briefcase size={16} aria-hidden className="text-ink-3" />{EMPLOYMENT_LABEL[r.employmentType]}</span>
                  {r.location && <span className="inline-flex items-center gap-1.5"><MapPin size={16} aria-hidden className="text-ink-3" />{r.location}</span>}
                </p>
                {r.summary && <p className="mt-3 text-[15px] text-ink-2">{r.summary}</p>}
                {r.body && (
                  <details className="group mt-3">
                    <summary className="tap inline-flex min-h-11 cursor-pointer items-center rounded-md text-sm font-semibold text-accent underline underline-offset-2 hover:text-accent-strong">
                      <span className="group-open:hidden">Read the full description</span>
                      <span className="hidden group-open:inline">Hide the description</span>
                    </summary>
                    <Markdown source={r.body} className="mt-3" />
                  </details>
                )}
                {email && (
                  <p className="mt-4 text-sm text-ink-2">
                    To apply, email your CV to{" "}
                    <a href={`mailto:${email}?subject=${encodeURIComponent(`Application: ${r.title}`)}`} className="font-medium text-accent underline underline-offset-2 hover:text-accent-strong">{email}</a>{" "}
                    with the role title in the subject.
                  </p>
                )}
              </li>
            ))}
          </ul>
          {!email && (
            <p className="mt-6 text-sm text-ink-2">
              To apply, <Link href="/contact?subject=Careers" className="font-medium text-accent underline underline-offset-2 hover:text-accent-strong">send us a message</Link> with the role title.
            </p>
          )}
        </>
      )}
    </ContentPage>
  );
}
