import type { Metadata } from "next";
import Link from "next/link";
import { ChipNav, DeveloperCardView, SearchBox } from "@/components/directory/DirectoryUI";
import { Buildings } from "@/components/icons";
import { PageHeader } from "@/components/project/PageHeader";
import { Pagination } from "@/components/project/Pagination";
import { btn, EmptyState } from "@/components/ui";
import { PRIORITY_AREAS } from "@/lib/area-rank";
import { accessResolver, listFields } from "@/lib/access";
import { getCurrentUser } from "@/lib/auth";
import { listDirectory } from "@/lib/developer-directory";
import { developerDirectorySchema, directoryHref, LETTERS } from "@/lib/directory-core";
import { pageMeta } from "@/lib/seo/page-meta";

export const dynamic = "force-dynamic";

type SP = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata({ searchParams }: { searchParams: SP }): Promise<Metadata> {
  const p = developerDirectorySchema.parse(await searchParams);
  const filtered = !!(p.q || p.letter || p.area || p.page > 1);
  return pageMeta({
    title: "Developers: find a builder by name or project",
    description: "Developers with MahaRERA-registered projects in the Mumbai Metropolitan Region. Search by developer or project name, browse A–Z or by area.",
    alternates: { canonical: "/developers" },
    // Filtered / searched views are not separate pages for search engines.
    robots: filtered ? { index: false, follow: true } : undefined,
  });
}

export default async function DevelopersPage({ searchParams }: { searchParams: SP }) {
  const p = developerDirectorySchema.parse(await searchParams);
  const [dir, access] = await Promise.all([listDirectory(p), getCurrentUser().then(accessResolver)]);
  // "Known for" unit counts follow the global public-access policy for units (lib/access listFields).
  const unitsOk = listFields(access).units;
  const { total, page, pageSize } = dir;
  const items = unitsOk ? dir.items : dir.items.map((d) => ({ ...d, knownFor: d.knownFor.map((k) => ({ ...k, units: null })) }));
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const base = { q: p.q, letter: p.letter, area: p.area };
  const href = (over: Partial<Record<keyof typeof base | "page", string | number | null>>) => directoryHref("/developers", { ...base, page: null, ...over });
  const areaLabel = PRIORITY_AREAS.find((a) => a.key === p.area)?.label ?? null;
  const filtered = !!(p.q || p.letter || p.area);

  return (
    <main className="mx-auto max-w-6xl px-4 py-6 pb-24">
      <PageHeader
        crumbs={[{ label: "Explore", href: "/" }, { label: "Developers" }]}
        title="Developers"
        description={
          <p>
            Know the project but not the builder? Search by <strong className="font-semibold text-ink">project name</strong> too. Developers that build
            through several companies are shown once, with all their projects.
          </p>
        }
      />

      <div className="mt-5 space-y-4">
        <SearchBox
          id="dq" label="Search developers or projects" value={p.q} placeholder="e.g. Lodha, or a project like “Bhoomi Castle”"
          hidden={{ letter: p.letter, area: p.area }}
          hint="Matches developer names, the companies they register under, and their project names."
        />
        <ChipNav
          label="Filter by area"
          scroll
          items={[
            { href: href({ area: null }), label: "All areas", active: !p.area },
            ...PRIORITY_AREAS.map((a) => ({ href: href({ area: a.key }), label: a.label, active: p.area === a.key })),
          ]}
        />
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
          <span className="font-semibold tabular-nums text-ink">{total.toLocaleString("en-IN")}</span> developer{total === 1 ? "" : "s"}
          {p.q && <> matching “{p.q}”</>}
          {p.letter && <> starting with “{p.letter}”</>}
          {areaLabel && <> with projects in {areaLabel}</>}
          {filtered && (
            <>
              {" · "}
              <Link href="/developers" className="font-medium text-accent underline underline-offset-2 hover:text-ink">Clear filters</Link>
            </>
          )}
        </p>
        {items.length === 0 ? (
          <EmptyState
            icon={Buildings}
            title="No developers found"
            action={
              <span className="flex flex-wrap justify-center gap-2">
                {p.q && <Link href={directoryHref("/projects", { q: p.q })} className={btn({ variant: "primary", size: "sm" })}>Search projects for “{p.q}”</Link>}
                <Link href="/developers" className={btn({ variant: "secondary", size: "sm" })}>Show all developers</Link>
              </span>
            }
          >
            {p.q ? "Try a shorter name or a different spelling. We search developer names, their registered companies and project names." : "No developers match these filters."}
          </EmptyState>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((d) => <DeveloperCardView key={`${d.kind}-${d.id}`} d={d} showArea={areaLabel} />)}
          </ul>
        )}
        {items.length > 0 && (
          <p className="mt-4 text-xs text-ink-3">
            “Known for” lists each developer&apos;s largest projects by units registered with MahaRERA (phases of one project counted together; ties go to
            the most recent registration). It is not a popularity ranking.
          </p>
        )}
      </div>

      <Pagination page={page} totalPages={totalPages} prevHref={page > 1 ? href({ page: page - 1 }) : null} nextHref={page < totalPages ? href({ page: page + 1 }) : null} />
    </main>
  );
}
