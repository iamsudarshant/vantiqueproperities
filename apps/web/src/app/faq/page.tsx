import type { Metadata } from "next";
import Link from "next/link";
import { ContentPage } from "@/components/content/ContentPage";
import { JsonLd } from "@/components/content/JsonLd";
import { CaretDown } from "@/components/icons";
import { MAHARERA_ASSESSMENT_DATE } from "@/lib/dd/source-label";
import { pageMeta } from "@/lib/seo/page-meta";

const DESCRIPTION = "How Vantique Properties works: where the MahaRERA data comes from, what the risk score and coverage mean, and how to report a correction.";

export const metadata: Metadata = pageMeta({
  title: "Frequently asked questions",
  description: DESCRIPTION,
  alternates: { canonical: "/faq" },
  openGraph: { title: "FAQ · Vantique Properties", description: DESCRIPTION, url: "/faq", type: "website" },
});

type Faq = { id: string; q: string; a: string; link?: { href: string; label: string } };

/** Answers describe the site as built (risk engine: src/lib/dd/risk.ts; verdict visibility: team only). */
const GROUPS: { title: string; items: Faq[] }[] = [
  {
    title: "The data",
    items: [
      {
        id: "what-is-maharera",
        q: "What is MahaRERA?",
        a: "MahaRERA is the Maharashtra Real Estate Regulatory Authority, set up under the Real Estate (Regulation and Development) Act, 2016. Projects that must be registered under the Act get a MahaRERA registration number, and the promoter publishes project details, documents and progress updates on the official MahaRERA website.",
      },
      {
        id: "where-from",
        q: "Where does your information come from?",
        a: `From public sources, including a manual assessment of the MahaRERA official website on ${MAHARERA_ASSESSMENT_DATE} and AskRera's analysis of MahaRERA filings (CC BY 4.0). Locations and nearby places use open data such as OpenStreetMap and Wikidata. Every fact on a project page shows its source and date.`,
      },
      {
        id: "how-current",
        q: "How up to date is it?",
        a: "Each fact carries the date it was assessed. Registrations, completion dates and complaints can change after that date, so always confirm the current position on the official MahaRERA website using the registration number before you decide anything.",
      },
      {
        id: "no-pin",
        q: "Why do some projects have no pin on the map?",
        a: "MahaRERA does not publish coordinates. We place a project on the map only once its location has been verified or reviewed from an open source. Until then the page says the location is pending, rather than guessing.",
      },
      {
        id: "unavailable",
        q: "Why do some fields say “Unavailable”?",
        a: "Because we do not have that value from a source we trust. We never fill a gap with an estimate presented as fact.",
      },
    ],
  },
  {
    title: "Risk score and coverage",
    items: [
      {
        id: "risk-score",
        q: "What does the risk score mean?",
        a: "Where we have assessed a registration, we score eight areas from 0 to 100 (higher means more risk): land and title, legal and litigation, promoter financial health, regulatory approvals, construction and possession, financial encumbrances, building/unit/parking details, and location and environment. The areas are weighted into an overall score shown as a band: Low (0–19), Moderate (20–39), High (40–59), Very high (60–79) or Critical (80–100). A single serious fact can raise an area's score on its own, so it cannot be averaged away.",
      },
      {
        id: "coverage",
        q: "What is coverage?",
        a: "Coverage is the share of checks for which we actually had information. Any check we could not complete counts as a middle score of 50, never as 0, so missing information can never make a project look low-risk. A low coverage means the score rests on little evidence.",
      },
      {
        id: "is-it-advice",
        q: "Does a low risk score mean a project is safe to buy?",
        a: "No. The score is informational only and is not legal, financial or investment advice. It reflects the information we hold, which may be incomplete or out of date. Please verify independently and take professional advice before making any decision.",
        link: { href: "/disclaimer", label: "Read the disclaimer" },
      },
      {
        id: "verdict",
        q: "Why don't you say whether to buy?",
        a: "Buy / hold recommendations are used internally by the Vantique Properties team only. The public pages show the risk score, coverage and the cited findings, so you can see the evidence and draw your own conclusions with professional advice.",
      },
    ],
  },
  {
    title: "Using the site",
    items: [
      {
        id: "account",
        q: "Do I need an account?",
        a: "No. You can browse projects, developers and areas without one. Signing in with your email lets you save projects and searches.",
      },
      {
        id: "enquiry",
        q: "What happens when I send an enquiry?",
        a: "Your enquiry comes to the Vantique Properties team, who will contact you using the details you gave. You must agree to be contacted before sending it.",
        link: { href: "/privacy", label: "How we handle your data" },
      },
      {
        id: "correction",
        q: "I found a mistake. How do I report it?",
        a: "Use the contact form and choose “Report a data correction”. Include the project name or MahaRERA registration number and what should change, with a source if you have one. Our team reviews every report.",
        link: { href: "/contact", label: "Report a correction" },
      },
      {
        id: "my-data",
        q: "How can I see or delete my personal data?",
        a: "Write to us using the contact form and choose “Privacy or data request”, or contact our grievance officer as described in the privacy policy.",
        link: { href: "/privacy#rights", label: "Your rights" },
      },
    ],
  },
];

export default function FaqPage() {
  const all = GROUPS.flatMap((g) => g.items);
  return (
    <ContentPage crumbs={[{ label: "Home", href: "/" }, { label: "FAQ" }]} eyebrow="Help" title="Frequently asked questions" description={DESCRIPTION}>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "FAQPage",
          mainEntity: all.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
        }}
      />
      <div className="space-y-10">
        {GROUPS.map((g, gi) => (
          <section key={g.title} aria-labelledby={`faq-group-${gi}`}>
            <h2 id={`faq-group-${gi}`} className="font-display text-2xl font-semibold tracking-tight text-ink">{g.title}</h2>
            <div className="mt-4 divide-y divide-line rounded-lg border border-line bg-surface shadow-xs">
              {g.items.map((f) => (
                <details key={f.id} id={f.id} className="group scroll-mt-24" data-faq>
                  <summary className="tap flex min-h-11 cursor-pointer list-none items-center justify-between gap-4 px-4 py-3 text-left font-medium text-ink transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent md:px-5 [&::-webkit-details-marker]:hidden">
                    <h3 className="text-[15px] font-semibold">{f.q}</h3>
                    <CaretDown size={20} aria-hidden className="shrink-0 text-ink-3 transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none" />
                  </summary>
                  <div className="px-4 pb-4 text-[15px] leading-relaxed text-ink-2 md:px-5">
                    <p>{f.a}</p>
                    {f.link && (
                      <p className="mt-2">
                        <Link href={f.link.href} className="font-medium text-accent underline underline-offset-2 hover:text-accent-strong">{f.link.label}</Link>
                      </p>
                    )}
                  </div>
                </details>
              ))}
            </div>
          </section>
        ))}
      </div>
      <p className="mt-10 text-sm text-ink-2">
        Still have a question? <Link href="/contact" className="font-medium text-accent underline underline-offset-2 hover:text-accent-strong">Contact us</Link>.
      </p>
    </ContentPage>
  );
}
