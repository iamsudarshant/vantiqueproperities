import type { Metadata } from "next";
import Link from "next/link";
import { CompanyDetails, ContentPage, hasCompanyDetails, hasSocial, Prose, SocialLinks } from "@/components/content/ContentPage";
import { getSiteSettings } from "@/lib/content/settings";
import { MAHARERA_ASSESSMENT_DATE } from "@/lib/dd/source-label";
import { pageMeta } from "@/lib/seo/page-meta";

export const dynamic = "force-dynamic";

const DESCRIPTION =
  "Vantique Properties maps MahaRERA-registered real-estate projects across the Mumbai Metropolitan Region and shows the source and date behind every fact.";

export const metadata: Metadata = pageMeta({
  title: "About us",
  description: DESCRIPTION,
  alternates: { canonical: "/about" },
  openGraph: { title: "About Vantique Properties", description: DESCRIPTION, url: "/about", type: "website" },
});

export default async function AboutPage() {
  const s = await getSiteSettings();
  const aside = hasCompanyDetails(s) || hasSocial(s) ? (
    <>
      <CompanyDetails s={s} />
      {hasSocial(s) && (
        <section aria-labelledby="follow-us" className="rounded-lg border border-line bg-surface p-5 shadow-xs">
          <h2 id="follow-us" className="font-display text-lg font-semibold text-ink">Follow us</h2>
          <SocialLinks s={s} className="mt-3" />
        </section>
      )}
    </>
  ) : undefined;
  return (
    <ContentPage
      crumbs={[{ label: "Home", href: "/" }, { label: "About us" }]}
      eyebrow="About us"
      title="Property information you can check"
      description={DESCRIPTION}
      aside={aside}
    >
      <Prose>
        <h2>What we do</h2>
        <p>
          Vantique Properties brings together information about real-estate projects registered with MahaRERA in Mumbai,
          Thane, Navi Mumbai, Palghar and Raigad, and puts it on a map. For each project we show the registration details we
          have assessed, where the project is (only once its location has been verified or reviewed), and what is still
          unknown.
        </p>

        <h2>How we work</h2>
        <ul>
          <li>
            <strong>Sources first.</strong> Registry facts come from public sources, including a manual assessment of the
            official MahaRERA website on {MAHARERA_ASSESSMENT_DATE}. Every fact on a project page carries its source and date.
          </li>
          <li>
            <strong>Honest gaps.</strong> When we do not have a value, we say it is unavailable. We never fill a gap with an
            estimate presented as fact.
          </li>
          <li>
            <strong>Verified locations.</strong> MahaRERA does not publish coordinates. A project appears on the map at a
            location only after it has been verified or reviewed from an open source such as OpenStreetMap.
          </li>
          <li>
            <strong>Risk, explained.</strong> Where we have assessed a registration, the project page shows a risk score
            with its coverage and the findings behind it. See the <Link href="/faq">FAQ</Link> for how it works.
          </li>
          <li>
            <strong>Corrections welcome.</strong> If you spot something wrong, <Link href="/contact">tell us</Link> and
            our team will review it.
          </li>
        </ul>

        <h2>What we are not</h2>
        <p>
          The information on this site is not legal, financial or investment advice. Please verify independently with the
          official authorities, and take professional advice, before making any decision. Read the full{" "}
          <Link href="/disclaimer">disclaimer</Link>.
        </p>
      </Prose>
    </ContentPage>
  );
}
