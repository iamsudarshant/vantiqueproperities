import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, PageHeader, SectionCard, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { ArrowSquareOut, MagnifyingGlass, UsersThree } from "@/components/icons";
import { btn, EmptyState, inputCls } from "@/components/ui";
import { requireRole } from "@/lib/authz";
import { SIGNAL_LABEL } from "@/lib/entities/developer-mapping";
import { getBrandForMapping, searchPromotersForMapping, suggestPromotersForBrand } from "@/lib/entities/developer-mapping-db";
import { EditBrandForm, LinkPromotersForm, MembersForm, OverrideForm, RemoveOverrideButton, type LinkRow } from "../MappingForms";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Developer mapping", robots: { index: false } };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default async function AdminDeveloper({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireRole("editor");
  const groupId = Number((await params).id);
  if (!Number.isInteger(groupId) || groupId <= 0) notFound();
  const sp = await searchParams;
  const pq = one(sp.pq).trim().slice(0, 100);
  const brand = await getBrandForMapping(groupId);
  if (!brand) notFound();
  const [suggestions, found] = await Promise.all([suggestPromotersForBrand(groupId), pq ? searchPromotersForMapping(pq) : Promise.resolve([])]);
  const confirmed = brand.members.filter((m) => m.status === "confirmed").length;
  const foundRows: LinkRow[] = found.map((p) => ({
    developerId: p.developerId, legalName: p.legalName, projects: p.projects,
    current: p.brand ? { name: p.brand.name, status: p.brand.status, same: p.brand.id === groupId } : null,
  }));
  const sugRows: LinkRow[] = suggestions.map((c) => ({
    developerId: c.developerId, legalName: c.legalName, projects: c.projects, score: c.score,
    current: c.currentBrand ? { name: c.currentBrand, status: "linked", same: false } : null,
    reasons: c.signals.map((s) => ({ label: SIGNAL_LABEL[s.kind], detail: s.detail })),
  }));

  return (
    <div className="space-y-6">
      <PageHeader
        title={brand.name}
        back={{ href: "/admin/developers", label: "Developer mapping" }}
        description="Promoters linked here are this developer's legal entities. Confirmed links (and project overrides) decide what the public developer and project pages show."
        actions={confirmed > 0 || brand.overrides.length > 0 ? (
          <Link href={`/developers/${brand.slug}`} className={btn({ variant: "secondary", size: "sm" })}>
            <ArrowSquareOut size={16} aria-hidden /> Public page
          </Link>
        ) : undefined}
      >
        <p className="mt-2 text-sm text-ink-2">
          <span className="font-semibold tabular-nums text-ink">{confirmed}</span> confirmed ·{" "}
          <span className="font-semibold tabular-nums text-ink">{brand.members.length - confirmed}</span> suggested ·{" "}
          <span className="font-semibold tabular-nums text-ink">{brand.overrides.length}</span> project overrides
          {brand.logo && <> · logo <Badge tone={brand.logo.approved ? "verified" : "indicative"}>{brand.logo.approved ? "approved" : `${brand.logo.status} review`}</Badge></>}
        </p>
        {one(sp.created) === "1" && <p role="status" className="mt-2 text-sm text-verified">Developer created. Link its promoters below.</p>}
      </PageHeader>

      <SectionCard id="details" title="Developer details">
        <EditBrandForm brand={{ id: brand.id, name: brand.name, website: brand.website }} />
      </SectionCard>

      <SectionCard id="members" title="Linked promoters" description="Confirm a link once you have checked it. Suggested links are kept for review but not shown publicly.">
        {brand.members.length === 0 ? (
          <EmptyState icon={UsersThree} title="No promoters linked yet">Search below or pick from the suggestions.</EmptyState>
        ) : (
          <MembersForm groupId={brand.id} members={brand.members} />
        )}
      </SectionCard>

      <SectionCard id="suggestions" title="Suggested matches" description="From real data only: same official website, shared director (DIN), same registered address, same person name in RERA filings, projects named after the developer, or the same distinctive first word. Review each one; nothing is linked automatically.">
        {sugRows.length === 0 ? (
          <p className="text-sm text-ink-2">No suggestions right now.</p>
        ) : (
          <LinkPromotersForm groupId={brand.id} rows={sugRows} suggestions caption="Suggested promoters" />
        )}
      </SectionCard>

      <SectionCard id="add" title="Add promoters" description="Search any promoter by name or #id, tick one or more, and link them.">
        <form role="search" aria-label="Find promoters to link" className="flex max-w-xl items-end gap-2">
          <div className="min-w-0 flex-1">
            <label htmlFor="pq" className="block text-sm font-medium text-ink">Promoter name or #id</label>
            <div className="relative mt-1">
              <MagnifyingGlass size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3" aria-hidden />
              <input id="pq" name="pq" type="search" defaultValue={pq} className={`${inputCls} pl-9`} />
            </div>
          </div>
          <button type="submit" className={btn({ variant: "primary" })}>Search</button>
        </form>
        {pq && (foundRows.length ? (
          <LinkPromotersForm groupId={brand.id} rows={foundRows} caption={`Promoters matching ${pq}`} />
        ) : (
          <p className="text-sm text-ink-2" role="status">No promoters match “{pq}”.</p>
        ))}
      </SectionCard>

      <SectionCard id="overrides" title="Project overrides" description="For a single project that belongs to this developer although its promoter is mapped elsewhere (or not at all).">
        <OverrideForm groupId={brand.id} />
        {brand.overrides.length > 0 && (
          <div className={tableWrapCls}>
            <table className={tableCls}>
              <caption className="sr-only">Projects assigned to this developer</caption>
              <thead><tr><th scope="col" className={thCls}>Project</th><th scope="col" className={thCls}>Promoter</th><th scope="col" className={thCls}>Why</th><th scope="col" className={thCls}><span className="sr-only">Actions</span></th></tr></thead>
              <tbody className={tbodyCls}>
                {brand.overrides.map((o) => (
                  <tr key={o.projectId} data-override={o.projectId}>
                    <td className={tdCls}><Link href={`/projects/${o.projectSlug}`} className="text-accent underline">{o.projectName}</Link><span className="block font-mono text-xs text-ink-3">{o.reraIds}</span></td>
                    <td className={`${tdCls} text-xs`}>{o.promoter ?? "–"}</td>
                    <td className={`${tdCls} max-w-md text-xs text-ink-2 wrap-anywhere`}>{o.note}</td>
                    <td className={tdCls}><RemoveOverrideButton groupId={brand.id} projectId={o.projectId} name={o.projectName} /></td>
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
