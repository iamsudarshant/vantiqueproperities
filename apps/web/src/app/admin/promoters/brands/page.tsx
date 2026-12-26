import Link from "next/link";
import { Badge, PageHeader, SectionCard, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { EmptyState } from "@/components/ui";
import { UsersThree } from "@/components/icons";
import { requireRole } from "@/lib/authz";
import { pool } from "@/lib/db";
import { listBrandGroups, openSuggestions } from "@/lib/entities/brands-db";
import { ConfirmSuggestion, DismissSuggestion, LinkBrandForm, UnlinkButton } from "../BrandForms";
import { BulkBar, BulkProvider, RowSelect } from "@/components/admin/BulkBar";
import { Pager } from "@/components/admin/Page";
import { TableFilters } from "@/components/admin/TableFilters";
import { filterHref, filterParams, parseFilters } from "@/lib/admin-filters";
import { bulkBrandSuggestionsAction } from "../brand-actions";
import { BRAND_SPEC, filterSuggestions, SUGGESTION_KINDS } from "./filters";

export const dynamic = "force-dynamic";

const KIND_LABEL = { name_token: "Same first word", project_brand: "Projects carry the brand", shared_director: "Shared director" } as const;
const PER_PAGE = 30;
const CONFIRM_ALL_WARNING =
  "Many “same first word” (name_token) suggestions group UNRELATED businesses that only share a common word: devotional words and given names (e.g. “Mohammed”, “Rajendra”) are frequent. Confirming links every listed promoter under one brand badge on the public map. Prefer the project_brand option below, or narrow the filter first.";

export default async function AdminBrands({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireRole("editor");
  const sp = await searchParams;
  const f = parseFilters(sp, BRAND_SPEC);
  const [brands, suggestions] = await Promise.all([listBrandGroups(pool()), openSuggestions(pool())]);
  const linked = brands.reduce((n, b) => n + b.members.length, 0);
  const dev = Number(Array.isArray(sp.dev) ? sp.dev[0] : sp.dev);
  const matching = filterSuggestions(suggestions, f);
  const pages = Math.ceil(matching.length / PER_PAGE);
  const shown = matching.slice((f.page - 1) * PER_PAGE, f.page * PER_PAGE);
  const filter = filterParams(f);
  // Safer bulk option: project_brand suggestions with at least N company/LLP members (N = the "Member count" minimum, default 2).
  const n = Math.max(2, f.min ?? 2);
  const safeFilter = { kind: "project_brand", companies: "1", min: String(n) };
  const safeCount = filterSuggestions(suggestions, parseFilters(safeFilter, BRAND_SPEC)).length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Brands"
        back={{ href: "/admin/promoters", label: "Promoters" }}
        description="Link the legal entities (often one SPV per project) that market under one brand, so every project of the brand shows the same badge on the map. Each link needs evidence and can be undone; every change is audit-logged."
      >
        <p className="mt-2 text-sm text-ink-2">
          <span className="font-semibold tabular-nums text-ink">{brands.length}</span> brands ·{" "}
          <span className="font-semibold tabular-nums text-ink">{linked}</span> promoters linked ·{" "}
          <span className="font-semibold tabular-nums text-ink">{suggestions.length}</span> open suggestions
        </p>
      </PageHeader>

      <SectionCard id="link" title="Link a promoter to a brand" description="Choose an existing brand or create a new one.">
        <LinkBrandForm brands={brands.map((b) => ({ groupId: b.groupId, name: b.name }))} defaultDeveloperId={Number.isInteger(dev) && dev > 0 ? dev : undefined} />
      </SectionCard>

      <SectionCard
        id="suggestions"
        title="Suggestions"
        description="Built only from registry data: promoter names sharing a distinctive first word, SPVs whose projects are named after a brand, and shared directors (when entered). Generic words, given names and words under 4 letters are never suggested."
      >
        <TableFilters
          label="Filter suggestions"
          values={filter}
          resultLabel={`${matching.length.toLocaleString("en-IN")} of ${suggestions.length.toLocaleString("en-IN")} suggestions match`}
          fields={[
            { kind: "search", label: "Search", placeholder: "Brand, promoter name or #id" },
            { kind: "select", name: "kind", label: "Kind", allLabel: "All kinds", options: SUGGESTION_KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] })) },
            { kind: "select", name: "companies", label: "Members", allLabel: "All promoters", options: [{ value: "1", label: "Companies/LLPs only" }] },
            { kind: "range", label: "Member count", min: 1, max: 10000, step: 1 },
            { kind: "sort", options: [{ value: "members", label: "Members" }, { value: "name", label: "Brand name" }] },
          ]}
        />
        <BulkProvider pageIds={shown.map((x) => x.id)}>
          <BulkBar
            action={bulkBrandSuggestionsAction}
            noun="suggestions"
            total={matching.length}
            filter={filter}
            allWarning={CONFIRM_ALL_WARNING}
            decisions={[
              {
                decision: "confirm", label: "Confirm", past: "Confirmed", variant: "primary", allowAll: true,
                warning: f.sel.companies === "1" ? "Only the company/LLP members listed are linked." : "Every listed member of each suggestion is linked.",
                irreversible: "Each link is audit-logged and can be undone per promoter with “Unlink”, but there is no bulk undo.",
              },
              { decision: "dismiss", label: "Dismiss", past: "Dismissed", variant: "danger", irreversible: "Dismissed members are not suggested again for these brands." },
            ]}
            presets={[{
              key: "safe",
              label: `Confirm all project_brand suggestions with ≥ ${n} company/LLP members`,
              decision: "confirm",
              filter: safeFilter,
              count: safeCount,
              warning: `Links only the company/LLP members of “projects carry the brand” suggestions that have at least ${n} such members. Firms and proprietors are left out.`,
            }]}
          />
          {matching.length === 0 ? (
            <EmptyState icon={UsersThree} title={suggestions.length ? "No suggestions match" : "No open suggestions"}>
              {suggestions.length ? "Change or reset the filters." : "Every suggestion has been confirmed or dismissed."}
            </EmptyState>
          ) : (
            <ul className="space-y-4">
              {shown.map((sug) => (
                <li key={sug.id} className="rounded-lg border border-line p-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 items-start gap-1">
                      <span className="-my-2 -ml-2"><RowSelect id={sug.id} label={`suggestion ${sug.brandName} (${KIND_LABEL[sug.kind]})`} /></span>
                      <div className="min-w-0">
                        <p className="font-semibold text-ink">
                          {sug.brandName} <Badge tone="info">{KIND_LABEL[sug.kind]}</Badge>
                        </p>
                        <p className="mt-0.5 text-xs text-ink-2 wrap-anywhere">{sug.evidence}</p>
                      </div>
                    </div>
                    <ConfirmSuggestion suggestionId={sug.id} label={`Confirm all ${sug.members.length}`} />
                  </div>
                  <ul className="mt-2 divide-y divide-line">
                    {sug.members.map((m) => (
                      <li key={m.developerId} className="flex flex-wrap items-center justify-between gap-2 py-1.5 text-sm">
                        <span className="min-w-0">
                          <Link href={`/admin/promoters/${m.developerId}`} className="font-medium text-accent underline">{m.legalName}</Link>
                          <span className="ml-1 text-xs tabular-nums text-ink-3">#{m.developerId}</span>
                          <span className="block text-xs text-ink-3">{m.reason}</span>
                        </span>
                        <span className="flex flex-wrap items-center gap-1">
                          <ConfirmSuggestion suggestionId={sug.id} developerId={m.developerId} label="Link" />
                          <DismissSuggestion suggestionId={sug.id} developerId={m.developerId} name={m.legalName} />
                        </span>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </BulkProvider>
        <Pager
          prev={f.page > 1 ? filterHref("/admin/promoters/brands", f, { page: f.page - 1 }) : null}
          next={f.page < pages ? filterHref("/admin/promoters/brands", f, { page: f.page + 1 }) : null}
        />
      </SectionCard>

      <SectionCard id="brands" title="Brands and linked promoters">
        {brands.length === 0 ? (
          <EmptyState icon={UsersThree} title="No brands yet">Link a promoter above, or confirm a suggestion.</EmptyState>
        ) : (
          <div className={tableWrapCls}>
            <table className={tableCls}>
              <caption className="sr-only">Brands and their linked promoters</caption>
              <thead>
                <tr>
                  <th scope="col" className={thCls}>Brand</th>
                  <th scope="col" className={thCls}>Promoter</th>
                  <th scope="col" className={`${thCls} text-right`}>Registrations</th>
                  <th scope="col" className={thCls}>Evidence</th>
                  <th scope="col" className={thCls}>Confidence</th>
                  <th scope="col" className={thCls}><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className={tbodyCls}>
                {brands.flatMap((b) =>
                  (b.members.length ? b.members : [null]).map((m, i) => (
                    <tr key={`${b.groupId}-${m?.developerId ?? "empty"}`}>
                      <td className={`${tdCls} whitespace-nowrap font-medium text-ink`}>{i === 0 ? b.name : ""}</td>
                      {m ? (
                        <>
                          <td className={`${tdCls} min-w-56`}>
                            <Link href={`/admin/promoters/${m.developerId}`} className="text-accent underline">{m.legalName}</Link>
                            <span className="ml-1 text-xs tabular-nums text-ink-3">#{m.developerId}</span>
                          </td>
                          <td className={`${tdCls} text-right tabular-nums`}>{m.projects}</td>
                          <td className={`${tdCls} min-w-72 max-w-xl text-xs text-ink-2 wrap-anywhere`}>
                            <Badge tone={m.method === "manual" ? "accent" : "neutral"}>{m.method}</Badge> {m.evidence}
                          </td>
                          <td className={`${tdCls} tabular-nums`}>{m.confidence.toFixed(2)}</td>
                          <td className={tdCls}><UnlinkButton developerId={m.developerId} label={m.legalName} /></td>
                        </>
                      ) : (
                        <td className={`${tdCls} text-ink-3`} colSpan={5}>No linked promoters</td>
                      )}
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>
    </div>
  );
}
