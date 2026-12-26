import { publicFaq, type PublicProjectFacts } from "@/lib/seo/project-jsonld";

/**
 * Visible Q&A for the project page, built from public facts only (contract C8). Rendered for every role; the same
 * questions feed the FAQPage JSON-LD, so the markup and the structured data always match. Answers are plain text,
 * always visible (no collapsed content) so search engines and voice assistants can read them.
 */
export function PublicFaq({ facts }: { facts: PublicProjectFacts }) {
  const items = publicFaq(facts);
  if (!items.length) return <></>;
  return (
    <section aria-labelledby="public-faq-title" data-public-faq className="rounded-lg border border-line bg-surface p-4 shadow-xs md:p-6">
      <h2 id="public-faq-title" className="font-display text-xl font-semibold tracking-tight text-ink md:text-2xl">
        Questions about {facts.name}
      </h2>
      <div className="mt-4 divide-y divide-line">
        {items.map((x, i) => (
          <div key={i} className="py-3 first:pt-0 last:pb-0">
            <h3 className="text-[15px] font-semibold text-ink">{x.q}</h3>
            <p className="mt-1 text-[15px] leading-relaxed text-ink-2">{x.a}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
