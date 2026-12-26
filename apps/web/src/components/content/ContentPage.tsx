import type { ReactNode } from "react";
import { Envelope, MapPin, Phone, Clock } from "@/components/icons";
import { PageHeader } from "@/components/project/PageHeader";
import type { Crumb } from "@/components/project/Breadcrumbs";
import type { SiteSettings } from "@/lib/content/settings-schema";

/** Shared shell for the static content pages (About, Privacy, Terms, Disclaimer, FAQ, Contact, Careers, Blog). */
export function ContentPage({
  crumbs, eyebrow, title, description, children, aside, wide = false,
}: {
  crumbs: Crumb[]; eyebrow?: ReactNode; title: ReactNode; description?: ReactNode; children: ReactNode; aside?: ReactNode; wide?: boolean;
}) {
  return (
    <main className={`mx-auto ${wide || aside ? "max-w-6xl" : "max-w-3xl"} px-4 py-8 pb-24 md:py-12`}>
      <PageHeader crumbs={crumbs} eyebrow={eyebrow} title={title} description={description} />
      {aside ? (
        <div className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="min-w-0">{children}</div>
          <aside className="min-w-0 space-y-4">{aside}</aside>
        </div>
      ) : (
        <div className="mt-8">{children}</div>
      )}
    </main>
  );
}

/** Long-form text block (legal pages, about): serif h2s, comfortable measure, styled lists and links. */
export const proseCls =
  "max-w-[68ch] text-[15px] leading-relaxed text-ink-2 md:text-base " +
  "[&_h2]:mt-10 [&_h2]:scroll-mt-24 [&_h2]:font-display [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_h2]:text-ink " +
  "[&_h3]:mt-6 [&_h3]:text-base [&_h3]:font-semibold [&_h3]:text-ink [&_p]:mt-3 [&_ul]:mt-3 [&_ul]:list-disc [&_ul]:space-y-1.5 [&_ul]:pl-6 " +
  "[&_ul]:marker:text-accent [&_ol]:mt-3 [&_ol]:list-decimal [&_ol]:space-y-1.5 [&_ol]:pl-6 [&_strong]:font-semibold [&_strong]:text-ink " +
  "[&_a]:font-medium [&_a]:text-accent [&_a]:underline [&_a]:decoration-accent/40 [&_a]:underline-offset-2 hover:[&_a]:text-accent-strong " +
  "[&>*:first-child]:mt-0";

export function Prose({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`${proseCls} ${className}`}>{children}</div>;
}

/** "Last updated" line for legal pages; renders nothing when the owner has not set the date. */
export function EffectiveDate({ label, date }: { label: string; date: string | null }) {
  if (!date) return null;
  return <p className="mb-6 text-sm text-ink-3">{label}: <span className="font-medium text-ink-2">{date}</span></p>;
}

/** Company contact block built only from settings that are filled in. Returns null when nothing is set. */
export function CompanyDetails({ s, heading = "Company details", showHours = true }: { s: SiteSettings; heading?: string; showHours?: boolean }) {
  const rows: { icon: typeof Envelope; label: string; value: ReactNode }[] = [];
  if (s.registered_address) rows.push({ icon: MapPin, label: "Registered address", value: <span className="whitespace-pre-line">{s.registered_address}</span> });
  if (s.contact_email) rows.push({ icon: Envelope, label: "Email", value: <a href={`mailto:${s.contact_email}`} className="font-medium text-accent underline underline-offset-2 hover:text-accent-strong">{s.contact_email}</a> });
  if (s.contact_phone) rows.push({ icon: Phone, label: "Phone", value: <a href={`tel:${s.contact_phone.replace(/[^\d+]/g, "")}`} className="font-medium text-accent underline underline-offset-2 hover:text-accent-strong">{s.contact_phone}</a> });
  if (showHours && s.office_hours) rows.push({ icon: Clock, label: "Office hours", value: s.office_hours });
  const regs: [string, string | undefined][] = [["CIN / LLPIN", s.company_cin], ["GSTIN", s.company_gstin], ["MahaRERA agent registration", s.maharera_agent_reg_no]];
  const regRows = regs.filter((r): r is [string, string] => !!r[1]);
  if (!s.company_legal_name && !rows.length && !regRows.length) return null;
  return (
    <section aria-labelledby="company-details" className="rounded-lg border border-line bg-surface p-5 shadow-xs" data-company-details>
      <h2 id="company-details" className="font-display text-lg font-semibold text-ink">{heading}</h2>
      {s.company_legal_name && <p className="mt-1 text-sm font-medium text-ink">{s.company_legal_name}</p>}
      {rows.length > 0 && (
        <dl className="mt-4 space-y-3 text-sm">
          {rows.map((r) => (
            <div key={r.label} className="flex gap-3">
              <r.icon size={20} className="mt-0.5 shrink-0 text-accent" aria-hidden />
              <div className="min-w-0">
                <dt className="text-xs font-medium uppercase tracking-[0.08em] text-ink-3">{r.label}</dt>
                <dd className="wrap-anywhere mt-0.5 text-ink">{r.value}</dd>
              </div>
            </div>
          ))}
        </dl>
      )}
      {regRows.length > 0 && (
        <dl className="mt-4 grid gap-2 border-t border-line pt-4 text-sm">
          {regRows.map(([k, v]) => (
            <div key={k} className="flex flex-wrap justify-between gap-x-3">
              <dt className="text-ink-2">{k}</dt>
              <dd className="font-medium tabular-nums text-ink">{v}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

export const hasCompanyDetails = (s: SiteSettings) =>
  !!(s.company_legal_name || s.registered_address || s.contact_email || s.contact_phone || s.office_hours || s.company_cin || s.company_gstin || s.maharera_agent_reg_no);

export const hasSocial = (s: SiteSettings) => SOCIAL.some((x) => !!s[x.key]);

const SOCIAL: { key: keyof SiteSettings; label: string }[] = [
  { key: "social_linkedin", label: "LinkedIn" },
  { key: "social_instagram", label: "Instagram" },
  { key: "social_facebook", label: "Facebook" },
  { key: "social_x", label: "X (Twitter)" },
  { key: "social_youtube", label: "YouTube" },
];

/** Social profile links that are set (text links; no third-party scripts or embeds). */
export function SocialLinks({ s, className = "" }: { s: SiteSettings; className?: string }) {
  const links = SOCIAL.filter((x) => s[x.key]);
  if (!links.length) return null;
  return (
    <ul className={`flex flex-wrap gap-x-4 gap-y-2 text-sm ${className}`} aria-label="Social media">
      {links.map((x) => (
        <li key={x.key}>
          <a href={s[x.key]} rel="me noopener noreferrer" className="font-medium text-accent underline underline-offset-2 hover:text-accent-strong">{x.label}</a>
        </li>
      ))}
    </ul>
  );
}
