import type { Metadata } from "next";
import { CompanyDetails, ContentPage, hasCompanyDetails, hasSocial, SocialLinks } from "@/components/content/ContentPage";
import { getSiteSettings } from "@/lib/content/settings";
import { ContactForm } from "./ContactForm";
import { pageMeta } from "@/lib/seo/page-meta";

export const dynamic = "force-dynamic";

const DESCRIPTION = "Questions, corrections or privacy requests: send the Vantique Properties team a message.";

export const metadata: Metadata = pageMeta({
  title: "Contact us",
  description: DESCRIPTION,
  alternates: { canonical: "/contact" },
  openGraph: { title: "Contact Vantique Properties", description: DESCRIPTION, url: "/contact", type: "website" },
});

export default async function ContactPage({ searchParams }: { searchParams: Promise<{ subject?: string }> }) {
  const [s, sp] = await Promise.all([getSiteSettings(), searchParams]);
  const aside = hasCompanyDetails(s) || hasSocial(s) ? (
    <>
      <CompanyDetails s={s} heading="Reach us directly" />
      {hasSocial(s) && (
        <section aria-labelledby="contact-social" className="rounded-lg border border-line bg-surface p-5 shadow-xs">
          <h2 id="contact-social" className="font-display text-lg font-semibold text-ink">Follow us</h2>
          <SocialLinks s={s} className="mt-3" />
        </section>
      )}
    </>
  ) : undefined;
  return (
    <ContentPage crumbs={[{ label: "Home", href: "/" }, { label: "Contact us" }]} eyebrow="Contact" title="Contact us" description={DESCRIPTION} aside={aside}>
      <ContactForm defaultSubject={typeof sp.subject === "string" ? sp.subject.slice(0, 60) : undefined} />
    </ContentPage>
  );
}
