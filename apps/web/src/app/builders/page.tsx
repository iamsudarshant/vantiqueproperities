import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { ChipNav, SearchBox } from "@/components/directory/DirectoryUI";
import { Handshake, HardHat } from "@/components/icons";
import { PageHeader } from "@/components/project/PageHeader";
import { Pagination } from "@/components/project/Pagination";
import { btn, EmptyState } from "@/components/ui";
import { listBuilders } from "@/lib/builders";
import { directoryHref, LETTERS } from "@/lib/directory-core";
import { pageMeta } from "@/lib/seo/page-meta";

export const dynamic = "force-dynamic";

type SP = Promise<Record<string, string | string[] | undefined>>;

const schema = z.object({
  q: z.string().optional().transform((s) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, 80) || null),
  letter: z.string().optional().transform((s) => (s && (/^[A-Z]$/.test(s) || s === "#") ? s : null)),
  page: z.string().optional().transform((s) => Math.min(500, Math.max(1, Number.parseInt(s ?? "1", 10) || 1))),
});
const parse = async (sp: SP) => {
  const raw = await sp;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  return schema.parse({ q: one(raw.q), letter: one(raw.letter), page: one(raw.page) });
};

export async function generateMetadata({ searchParams }: { searchParams: SP }): Promise<Metadata> {
  const p = await parse(searchParams);
  return pageMeta({
    title: "Builders: projects listed on each builder's own website",
    description: "Builders in the Mumbai Metropolitan Region and the MahaRERA-registered projects they show on their own websites, including joint developments and projects registered by partner companies.",
    alternates: { canonical: "/builders" },
    robots: p.q || p.letter || p.page > 1 ? { index: false, follow: true } : undefined,
  });
}

export default async function BuildersPage({ searchParams }: { searchParams: SP }) {
  const p = await parse(searchParams);
  const { items, total, page, pageSize } = await listBuilders(p);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const href = (over: Partial<Record<"q" | "letter" | "page", string | number | null>>) => directoryHref("/builders", { q: p.q, letter: p.letter, page: null, ...over });
  const filtered = !!(p.q || p.letter);

  return (
    <main className="mx-auto max-w-6xl px-4 py-6 pb-24">
      <PageHeader
        crumbs={[{ label: "Explore", href: "/" }, { label: "Builders" }]}
        title="Builders"
        description={
          <p>
            Each builder&apos;s projects as shown on <strong className="font-semibold text-ink">its own website</strong>, matched to MahaRERA by registration
            number. A builder often develops through partner or project companies, so the MahaRERA promoter can be a different name. Projects shown by two or
            more builders are marked as joint developments.
          </p>
        }
      />

      <div className="mt-5 space-y-4">
        <SearchBox id="bq" label="Search builders or projects" value={p.q ?? ""} placeholder="e.g. Roswalt, or a project like “Raya”" hidden={{ letter: p.letter }}
          hint="Matches builder names, website addresses and the names of projects they list." />
        <ChipNav
          label="Filter by first letter"
          scroll
          items={[
            { href: href({ letter: null }), label: "All", active: !p.letter },
            ...LETTERS.map((l) => ({ href: href({ letter: l }), label: l, active: p.letter === l })),
            { href: href({ letter: "#" }), label: "#", active: p.letter === "#", title: "Names starting with a number or symbol" },
          ]}
        />
      </div>

      <div className="mt-6">
        <p className="mb-3 text-sm text-ink-2" role="status">
          <span className="font-semibold tabular-nums text-ink">{total.toLocaleString("en-IN")}</span> builder{total === 1 ? "" : "s"}
          {p.q && <> matching “{p.q}”</>}
          {p.letter && <> starting with “{p.letter}”</>}
          {filtered && (
            <>
              {" · "}
              <Link href="/builders" className="font-medium text-accent underline underline-offset-2 hover:text-ink">Clear filters</Link>
            </>
          )}
        </p>
        {items.length === 0 ? (
          <EmptyState icon={HardHat} title="No builders found" action={<Link href="/builders" className={btn({ variant: "secondary", size: "sm" })}>Show all builders</Link>}>
            {p.q ? "Try a shorter name or a different spelling." : "No builders match these filters."}
          </EmptyState>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((b) => (
              <li key={b.id} className="relative flex flex-col rounded-lg border border-line bg-surface p-4 transition-shadow duration-150 focus-within:shadow-sm hover:shadow-sm">
                <h2 className="text-base font-semibold leading-snug text-ink">
                  <Link href={`/builders/${b.slug}`} className="rounded-sm after:absolute after:inset-0 after:rounded-lg after:content-[''] hover:underline">{b.name}</Link>
                </h2>
                <p className="mt-0.5 truncate text-xs text-ink-3">{b.website.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</p>
                <p className="mt-2 text-sm tabular-nums text-ink-2">
                  <span className="font-medium text-ink">{b.projects}</span> {b.projects === 1 ? "project" : "projects"} · {b.ongoing} ongoing · {b.completed} completed
                </p>
                {b.partnerships > 0 && (
                  <p className="mt-1 flex items-center gap-1.5 text-xs text-accent-strong"><Handshake size={16} aria-hidden /> {b.partnerships} joint {b.partnerships === 1 ? "development" : "developments"}</p>
                )}
                {b.knownFor.length > 0 && <p className="mt-2 line-clamp-2 text-xs text-ink-3">Including {b.knownFor.join(", ")}</p>}
              </li>
            ))}
          </ul>
        )}
      </div>

      <Pagination page={page} totalPages={totalPages} prevHref={page > 1 ? href({ page: page - 1 }) : null} nextHref={page < totalPages ? href({ page: page + 1 }) : null} />

      <p className="mt-8 text-xs text-ink-3">
        Source: each builder&apos;s official website, read automatically where its robots.txt allows, and matched to MahaRERA registration numbers. Registry
        data: AskRera analysis of MahaRERA filings (CC BY 4.0).
      </p>
    </main>
  );
}
