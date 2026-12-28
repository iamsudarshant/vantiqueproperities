import type { Metadata } from "next";
import Link from "next/link";
import { CaretRight, MapTrifold } from "@/components/icons";
import { PageHeader } from "@/components/project/PageHeader";
import { btn, EmptyState } from "@/components/ui";
import { listDistricts } from "@/lib/directory";
import { pageMeta } from "@/lib/seo/page-meta";

export const dynamic = "force-dynamic";
export const metadata: Metadata = pageMeta({
  title: "Areas: districts of the Mumbai Metropolitan Region",
  description: "Browse MahaRERA-registered projects by district across the Mumbai Metropolitan Region.",
  alternates: { canonical: "/areas" },
});

/** /areas used to 404 (only /areas/<district>[/<taluka>] existed). */
export default async function AreasPage() {
  const districts = await listDistricts();
  return (
    <main className="mx-auto max-w-6xl px-4 py-6 pb-24">
      <PageHeader
        crumbs={[{ label: "Explore", href: "/" }, { label: "Areas" }]}
        title="Areas"
        description={<p>MahaRERA-registered projects by district, with talukas and wards on each district page.</p>}
      />
      <div className="mt-6">
        {districts.length === 0 ? (
          <EmptyState
            icon={MapTrifold}
            title="No areas yet"
            action={<Link href="/" className={btn({ variant: "secondary", size: "sm" })}>Open the map</Link>}
          >
            District boundaries have not been published yet.
          </EmptyState>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {districts.map((d) => (
              <li key={d.slug}>
                <Link
                  href={`/areas/${d.slug}`}
                  className="flex items-center gap-3 rounded-lg border border-line bg-surface p-4 transition-shadow duration-150 hover:shadow-sm focus-visible:shadow-sm"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold text-ink">{d.name}</span>
                    <span className="mt-0.5 block text-sm text-ink-2">
                      {d.active.toLocaleString("en-IN")} ongoing · {d.total.toLocaleString("en-IN")} total
                    </span>
                  </span>
                  <CaretRight size={18} className="shrink-0 text-ink-3" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}
