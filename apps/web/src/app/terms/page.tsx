import type { Metadata } from "next";
import Link from "next/link";
import { ContentPage, EffectiveDate, Prose } from "@/components/content/ContentPage";
import { formatLongDate } from "@/lib/content/dates";
import { getSiteSettings } from "@/lib/content/settings";
import { DATA_DISCLAIMER } from "@/lib/dd/source-label";
import { pageMeta } from "@/lib/seo/page-meta";

export const dynamic = "force-dynamic";

const DESCRIPTION = "The terms that apply when you use the Vantique Properties website.";

export const metadata: Metadata = pageMeta({
  title: "Terms of use",
  description: DESCRIPTION,
  alternates: { canonical: "/terms" },
  openGraph: { title: "Terms of use · Vantique Properties", description: DESCRIPTION, url: "/terms", type: "article" },
});

/** Draft terms; must be reviewed by the owner's lawyer before go-live (admin checklist). */
export default async function TermsPage() {
  const s = await getSiteSettings();
  const who = s.company_legal_name ? `${s.company_legal_name} (“Vantique Properties”, “we”, “us”)` : "Vantique Properties (“we”, “us”)";
  return (
    <ContentPage crumbs={[{ label: "Home", href: "/" }, { label: "Terms of use" }]} eyebrow="Legal" title="Terms of use" description={DESCRIPTION}>
      <EffectiveDate label="Effective from" date={formatLongDate(s.terms_effective_date)} />
      <Prose>
        <h2 id="agreement">Using this site</h2>
        <p>
          This website is operated by {who}. By using it you agree to these terms and to our{" "}
          <Link href="/privacy">privacy policy</Link>. If you do not agree, please do not use the site.
        </p>

        <h2 id="information">The information on this site</h2>
        <p>{DATA_DISCLAIMER}</p>
        <p>
          Risk scores, coverage figures, findings and any other assessment shown on the site are <strong>informational only</strong>.
          They are produced by fixed rules from the information we hold, which may be incomplete or out of date. They are not
          legal, financial or investment advice, not a recommendation to buy or not to buy, and not a substitute for your own
          checks or for professional advice.
        </p>
        <p>
          Prices, configurations and other details from developers or other sources are shown as indicative where we could not
          verify them. Always confirm with the promoter and the official authorities.
        </p>

        <h2 id="no-liability">Our responsibility</h2>
        <p>
          We take care in compiling the information, but we do not guarantee that it is accurate, complete or current. To the
          extent the law allows, we are not responsible for any loss arising from reliance on the site or from decisions made
          using it. Nothing in these terms limits any right you have that cannot be limited by law.
        </p>

        <h2 id="accounts">Accounts</h2>
        <p>
          Keep your sign-in codes and PIN private. You are responsible for activity under your account. We may suspend accounts
          that misuse the site.
        </p>

        <h2 id="acceptable-use">Acceptable use</h2>
        <ul>
          <li>Do not scrape, copy in bulk or republish the site&apos;s data without our written permission.</li>
          <li>Do not attempt to break, overload or gain unauthorised access to the site.</li>
          <li>Do not submit false, misleading or abusive enquiries, or other people&apos;s details without their consent.</li>
        </ul>

        <h2 id="content">Content and third-party sources</h2>
        <p>
          Some data and images belong to their owners and are shown with attribution under their licences (for example
          OpenStreetMap contributors and Creative Commons sources). Links to other websites are provided for convenience; we
          are not responsible for their content.
        </p>

        <h2 id="corrections">Corrections</h2>
        <p>
          If you believe something on the site is wrong, please <Link href="/contact">contact us</Link> with the project name
          or MahaRERA registration number and what should change. We review every report.
        </p>

        <h2 id="law">Governing law</h2>
        <p>These terms are governed by the laws of India.</p>

        <h2 id="changes">Changes</h2>
        <p>We may update these terms. The version on this page applies from its effective date.</p>
      </Prose>
    </ContentPage>
  );
}
