import type { Metadata } from "next";
import Link from "next/link";
import { Badge, PageHeader, SectionCard, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { Buildings, MagnifyingGlass } from "@/components/icons";
import { btn, EmptyState, inputCls } from "@/components/ui";
import { requireRole } from "@/lib/authz";
import { listBrandsForMapping, searchPromotersForMapping } from "@/lib/entities/developer-mapping-db";
import { CreateBrandForm } from "./MappingForms";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Developer mapping", robots: { index: false } };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default async function AdminDevelopers({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireRole("editor");
  const sp = await searchParams;
  const q = one(sp.q).trim().slice(0, 100);
  const pq = one(sp.pq).trim().slice(0, 100);
  const [brands, promoters] = await Promise.all([listBrandsForMapping(q), pq ? searchPromotersForMapping(pq) : Promise.resolve([])]);
  const confirmed = brands.reduce((n, b) => n + b.confirmed, 0);
  const suggested = brands.reduce((n, b) => n + b.suggested, 0);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Developer mapping"
        description="Map promoters (the legal entities on MahaRERA registrations, often one SPV per project) to the developer buyers know. Only confirmed links and project overrides are used on the public developer and project pages; suggestions are never applied automatically. Every change is audit-logged."
        actions={<Link href="/admin/promoters/brands" className={btn({ variant: "secondary", size: "sm" })}>Brand suggestions (name rules)</Link>}
      >
        <p className="mt-2 text-sm text-ink-2">
          <span className="font-semibold tabular-nums text-ink">{brands.length}</span> developers ·{" "}
          <span className="font-semibold tabular-nums text-ink">{confirmed}</span> confirmed links ·{" "}
          <span className="font-semibold tabular-nums text-ink">{suggested}</span> suggested links awaiting review
        </p>
      </PageHeader>

      <SectionCard id="find" title="Find a promoter" description="Search a legal entity by name or #id to see which developer it is mapped to.">
        <form role="search" aria-label="Promoters" className="flex max-w-xl items-end gap-2">
          {q && <input type="hidden" name="q" value={q} />}
          <div className="min-w-0 flex-1">
            <label htmlFor="pq" className="block text-sm font-medium text-ink">Promoter name or #id</label>
            <div className="relative mt-1">
              <MagnifyingGlass size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3" aria-hidden />
              <input id="pq" name="pq" type="search" defaultValue={pq} className={`${inputCls} pl-9`} />
            </div>
          </div>
          <button type="submit" className={btn({ variant: "primary" })}>Search</button>
        </form>
        {pq && (
          promoters.length === 0 ? (
            <p className="text-sm text-ink-2" role="status">No promoters match “{pq}”.</p>
          ) : (
            <div className={tableWrapCls}>
              <table className={tableCls}>
                <caption className="sr-only">Promoters matching {pq}</caption>
                <thead><tr><th scope="col" className={thCls}>Promoter</th><th scope="col" className={`${thCls} text-right`}>Projects</th><th scope="col" className={thCls}>Developer</th></tr></thead>
                <tbody className={tbodyCls}>
                  {promoters.map((p) => (
                    <tr key={p.developerId}>
                      <td className={tdCls}><Link href={`/admin/promoters/${p.developerId}`} className="text-accent underline">{p.legalName}</Link> <span className="text-xs text-ink-3">#{p.developerId}</span></td>
                      <td className={`${tdCls} text-right`}>{p.projects}</td>
                      <td className={tdCls}>
                        {p.brand ? (
                          <><Link href={`/admin/developers/${p.brand.id}`} className="text-accent underline">{p.brand.name}</Link> <Badge tone={p.brand.status === "confirmed" ? "verified" : "indicative"}>{p.brand.status}</Badge></>
                        ) : <span className="text-ink-3">Not mapped (open a developer below to link it)</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        )}
      </SectionCard>

      <SectionCard id="create" title="Create a developer" description="For a developer that is not listed yet. Then link its promoters on the developer's page.">
        <CreateBrandForm />
      </SectionCard>

      <SectionCard id="developers" title="Developers">
        <form role="search" aria-label="Developers" className="flex max-w-md items-end gap-2">
          {pq && <input type="hidden" name="pq" value={pq} />}
          <div className="min-w-0 flex-1">
            <label htmlFor="dq" className="block text-sm font-medium text-ink">Filter developers</label>
            <input id="dq" name="q" type="search" defaultValue={q} className={`${inputCls} mt-1`} />
          </div>
          <button type="submit" className={btn({ variant: "secondary" })}>Filter</button>
        </form>
        {brands.length === 0 ? (
          <EmptyState icon={Buildings} title="No developers found">Create one above.</EmptyState>
        ) : (
          <div className={tableWrapCls}>
            <table className={tableCls}>
              <caption className="sr-only">Developers and their mapping status</caption>
              <thead>
                <tr>
                  <th scope="col" className={thCls}>Developer</th>
                  <th scope="col" className={`${thCls} text-right`}>Confirmed</th>
                  <th scope="col" className={`${thCls} text-right`}>Suggested</th>
                  <th scope="col" className={`${thCls} text-right`}>Project overrides</th>
                  <th scope="col" className={thCls}>Website</th>
                </tr>
              </thead>
              <tbody className={tbodyCls}>
                {brands.map((b) => (
                  <tr key={b.id}>
                    <td className={`${tdCls} font-medium`}><Link href={`/admin/developers/${b.id}`} className="text-accent underline">{b.name}</Link></td>
                    <td className={`${tdCls} text-right`}>{b.confirmed}</td>
                    <td className={`${tdCls} text-right`}>{b.suggested ? <Badge tone="indicative">{b.suggested} to review</Badge> : 0}</td>
                    <td className={`${tdCls} text-right`}>{b.overrides}</td>
                    <td className={`${tdCls} max-w-xs truncate text-xs text-ink-2`}>{b.website ?? "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>
    </div>
  );
}
