import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, PageHeader, SectionCard, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { ArrowSquareOut, Info, ShieldCheck, Warning } from "@/components/icons";
import { EmptyState, StatusChip } from "@/components/ui";
import { requireRole } from "@/lib/authz";
import { getPromoter, licensedProviderEnabled } from "@/lib/entities/admin";
import { RISK_LABEL } from "@/lib/entities/risk";
import { formatInr } from "@/lib/format";
import { RegistryBadge, TypeBadge } from "../badges";
import { ChargeForm, DirectorForm, LicensedLookupForm, RegistryForm, RemoveRowForm } from "../PromoterForms";

export const dynamic = "force-dynamic";

const SECTIONS = [
  ["registry", "Registry"],
  ["directors", "Directors"],
  ["charges", "Charges"],
  ["group", "Group"],
  ["projects", "Projects"],
  ["provenance", "Provenance"],
] as const;

const EVIDENCE_LABEL: Record<string, string> = {
  exact_normalised_name: "Same legal name after normalisation",
  former_name: "Former name matches",
  shared_cin: "Same CIN / LLPIN",
  shared_pan: "Same PAN",
  shared_address: "Same registered address",
};
const evidenceLabel = (t: string) => (t.startsWith("shared_director:") ? `Shared director (DIN ${t.slice(16)})` : EVIDENCE_LABEL[t] ?? t);

const dash = (v: string | number | null | undefined) => (v == null || v === "" ? <span className="text-ink-3">Unavailable</span> : v);
const isUrl = (s: string | null) => !!s && /^https?:\/\//i.test(s);

export default async function AdminPromoter({ params }: { params: Promise<{ id: string }> }) {
  await requireRole("editor");
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) notFound();
  const p = await getPromoter(id);
  if (!p) notFound();
  const licensed = licensedProviderEnabled();
  const memberName = new Map(p.groupMembers.map((m) => [m.id, m.legal_name]));

  return (
    <div className="space-y-6">
      <PageHeader back={{ href: "/admin/promoters", label: "Promoters" }} title={p.legal_name}>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-ink-2">
          <span className="tabular-nums text-ink-3">#{p.id}</span>
          <TypeBadge type={p.promoter_type} />
          <RegistryBadge status={p.registry_status} />
          {p.cin_or_llpin && <span className="font-mono text-xs">{p.cin_or_llpin}</span>}
          {p.normalised_name && p.normalised_name !== p.legal_name && <span className="text-xs text-ink-3">Normalised: {p.normalised_name}</span>}
          <Link href={`/developers/${p.slug}`} className="inline-flex items-center gap-1 font-medium text-accent underline">Public page</Link>
        </div>
      </PageHeader>

      {p.riskFlags.length > 0 && (
        <div role="note" className="rounded-lg border border-indicative/30 bg-indicative-soft p-4">
          <p className="flex items-center gap-2 text-sm font-semibold text-indicative-strong"><Warning size={20} aria-hidden />Risk markers</p>
          <ul className="mt-2 list-disc space-y-1 pl-6 text-sm text-ink">
            {p.riskFlags.map((f) => <li key={f}>{RISK_LABEL[f]}</li>)}
          </ul>
        </div>
      )}

      <nav aria-label="Promoter sections" className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        <ul className="flex gap-1 text-sm">
          {SECTIONS.map(([hash, label]) => (
            <li key={hash}>
              <a href={`#${hash}`} className="tap inline-flex h-8 items-center whitespace-nowrap rounded-md border border-line bg-surface px-3 font-medium text-ink-2 hover:border-line-strong hover:text-ink">{label}</a>
            </li>
          ))}
        </ul>
      </nav>

      <SectionCard
        id="registry"
        title="Corporate registry"
        description="Enter values from an official document (MCA master data, certificate of incorporation, charge register). The MCA portal is CAPTCHA-gated and is never automated."
        aside={licensed ? <LicensedLookupForm developerId={p.id} /> : <Badge tone="neutral" title="Set MCA_PROVIDER_URL and MCA_PROVIDER_KEY to enable">Licensed provider not configured</Badge>}
      >
        {p.registry_status === "not_applicable" && (
          <p className="flex items-start gap-1.5 rounded-md bg-surface-2 p-3 text-sm text-ink-2">
            <Info size={16} aria-hidden className="mt-0.5 shrink-0" />
            This promoter type has no CIN or LLPIN. You can still record details if the type was inferred wrongly.
          </p>
        )}
        <RegistryForm
          developerId={p.id}
          values={{
            cin_or_llpin: p.cin_or_llpin, incorporation_date: p.incorporation_date, roc: p.roc, company_status: p.company_status,
            authorised_capital: p.authorised_capital, paid_up_capital: p.paid_up_capital, registered_address: p.registered_address,
            last_agm_date: p.last_agm_date, website: p.website,
          }}
        />
        {p.identifiers.length > 0 && (
          <div className="text-sm">
            <p className="font-medium text-ink">Identifier claims</p>
            <ul className="mt-1 space-y-1 text-ink-2">
              {p.identifiers.map((i) => (
                <li key={`${i.kind}-${i.value}`}><span className="font-mono text-xs">{i.value}</span> ({i.kind.toUpperCase()}, confidence {Number(i.confidence).toFixed(2)}) · {i.source_note}</li>
              ))}
            </ul>
          </div>
        )}
      </SectionCard>

      <SectionCard id="directors" title="Directors" description="Name, DIN and designation only (publicly published regulatory data).">
        {p.directors.length === 0 ? (
          <p className="text-sm text-ink-3">No directors recorded.</p>
        ) : (
          <div className={tableWrapCls}>
            <table className={tableCls}>
              <caption className="sr-only">Directors</caption>
              <thead><tr>
                <th scope="col" className={thCls}>DIN</th><th scope="col" className={thCls}>Name</th><th scope="col" className={thCls}>Designation</th>
                <th scope="col" className={thCls}>Appointed</th><th scope="col" className={thCls}>Ceased</th><th scope="col" className={thCls}>Remove</th>
              </tr></thead>
              <tbody className={tbodyCls}>
                {p.directors.map((d) => (
                  <tr key={d.din}>
                    <td className={`${tdCls} font-mono text-xs`}>{d.din}</td>
                    <td className={tdCls}>{d.name}</td>
                    <td className={tdCls}>{dash(d.designation)}</td>
                    <td className={`${tdCls} whitespace-nowrap tabular-nums`}>{dash(d.appointed_on)}</td>
                    <td className={`${tdCls} whitespace-nowrap tabular-nums`}>{d.ceased_on ?? <span className="text-ink-3">Current</span>}</td>
                    <td className={tdCls}><RemoveRowForm developerId={p.id} kind="director" value={d.din} label={`director ${d.name}`} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <DirectorForm developerId={p.id} />
        <p className="text-xs text-ink-3">Shared current directors link companies into a builder group the next time the resolver runs (npm run entities:resolve).</p>
      </SectionCard>

      <SectionCard id="charges" title="Charges" description="Secured loans registered against the company.">
        {p.charges.length === 0 ? (
          <p className="text-sm text-ink-3">No charges recorded.</p>
        ) : (
          <div className={tableWrapCls}>
            <table className={tableCls}>
              <caption className="sr-only">Charges</caption>
              <thead><tr>
                <th scope="col" className={thCls}>Lender</th><th scope="col" className={thCls}>Charge ID</th><th scope="col" className={`${thCls} text-right`}>Amount</th>
                <th scope="col" className={thCls}>Created</th><th scope="col" className={thCls}>Status</th><th scope="col" className={thCls}>Remove</th>
              </tr></thead>
              <tbody className={tbodyCls}>
                {p.charges.map((c) => (
                  <tr key={c.id}>
                    <td className={tdCls}>{dash(c.lender)}</td>
                    <td className={`${tdCls} font-mono text-xs`}>{dash(c.charge_id)}</td>
                    <td className={`${tdCls} text-right tabular-nums`}>{c.amount == null ? <span className="text-ink-3">Unavailable</span> : formatInr(c.amount)}</td>
                    <td className={`${tdCls} whitespace-nowrap tabular-nums`}>{dash(c.created_on)}</td>
                    <td className={tdCls}><Badge tone={c.status === "open" ? "indicative" : c.status === "satisfied" ? "verified" : "neutral"}>{c.status}</Badge></td>
                    <td className={tdCls}><RemoveRowForm developerId={p.id} kind="charge" value={String(c.id)} label={`charge from ${c.lender ?? "unknown lender"}`} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <ChargeForm developerId={p.id} />
      </SectionCard>

      <SectionCard
        id="group"
        title="Group and entity resolution"
        aside={p.group_match_confidence ? <Badge tone="info">Confidence {Number(p.group_match_confidence).toFixed(2)}</Badge> : undefined}
        description="Rows are never merged: spelling variants of one legal entity and related companies share a group, with the evidence that linked them."
      >
        <p className="text-sm">
          <Link href={`/admin/promoters/brands?dev=${p.id}#link`} className="font-medium text-accent underline">Link this promoter to a brand</Link>
          <span className="text-ink-3"> (or unlink it) on the Brands page.</span>
        </p>
        {p.variants.length > 0 && (
          <div className="text-sm">
            <p className="font-medium text-ink">Same legal entity (spelling variants)</p>
            <ul className="mt-1 space-y-1">
              {p.variants.map((v) => <li key={v.id}><Link href={`/admin/promoters/${v.id}`} className="text-accent underline">{v.legal_name}</Link> <span className="text-xs text-ink-3">#{v.id}</span></li>)}
            </ul>
          </div>
        )}
        {!p.group_id ? (
          <EmptyState icon={ShieldCheck} title="Not in a group">No other promoter shares this legal name, CIN, PAN, registered address or a current director.</EmptyState>
        ) : (
          <>
            <p className="text-sm text-ink-2">
              <span className="font-medium text-ink">{p.group_name}</span>{" "}
              {p.resolver_kind ? <Badge tone="accent">{p.resolver_kind === "builder_group" ? "Builder group" : "Legal-entity variants"}</Badge> : <Badge tone="neutral">Manual group</Badge>}
            </p>
            {p.evidence?.evidence && p.evidence.evidence.length > 0 && (
              <div className="text-sm">
                <p className="font-medium text-ink">Linking evidence</p>
                <ul className="mt-1 space-y-1.5">
                  {p.evidence.evidence.map((e, i) => (
                    <li key={i} className="text-ink-2">
                      <span className="font-medium text-ink">{evidenceLabel(e.type)}</span>
                      {e.confidence != null && <span className="tabular-nums text-ink-3"> ({e.confidence.toFixed(2)})</span>}
                      : <span className="wrap-anywhere font-mono text-xs">{e.value}</span>
                      {" — "}
                      {e.developer_ids.map((d) => memberName.get(d) ?? `#${d}`).join(" · ")}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className={tableWrapCls}>
              <table className={tableCls}>
                <caption className="sr-only">Group members</caption>
                <thead><tr>
                  <th scope="col" className={thCls}>Member</th><th scope="col" className={thCls}>Type</th><th scope="col" className={thCls}>CIN / LLPIN</th><th scope="col" className={`${thCls} text-right`}>Registrations</th>
                </tr></thead>
                <tbody className={tbodyCls}>
                  {p.groupMembers.map((m) => (
                    <tr key={m.id}>
                      <td className={tdCls}>{m.id === p.id ? <span className="font-medium">{m.legal_name} (this)</span> : <Link href={`/admin/promoters/${m.id}`} className="text-accent underline">{m.legal_name}</Link>}</td>
                      <td className={tdCls}><TypeBadge type={m.promoter_type} /></td>
                      <td className={`${tdCls} font-mono text-xs`}>{dash(m.cin_or_llpin)}</td>
                      <td className={`${tdCls} text-right tabular-nums`}>{m.projects}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </SectionCard>

      <SectionCard id="projects" title="Projects" description={`${p.projects.length} registration${p.projects.length === 1 ? "" : "s"}${p.firstRegistration ? `; first registered ${p.firstRegistration}` : ""}.`}>
        {p.projects.length === 0 ? (
          <p className="text-sm text-ink-3">No registrations linked.</p>
        ) : (
          <div className={tableWrapCls}>
            <table className={tableCls}>
              <caption className="sr-only">Registrations</caption>
              <thead><tr>
                <th scope="col" className={thCls}>RERA no.</th><th scope="col" className={thCls}>Name</th><th scope="col" className={thCls}>Status</th>
                <th scope="col" className={thCls}>Registered</th><th scope="col" className={thCls}>District</th><th scope="col" className={thCls}>Role</th>
              </tr></thead>
              <tbody className={tbodyCls}>
                {p.projects.map((r) => (
                  <tr key={r.rera_id}>
                    <td className={`${tdCls} whitespace-nowrap font-mono text-xs`}>{r.rera_id}</td>
                    <td className={`${tdCls} min-w-48`}>{r.project_id ? <Link href={`/admin/projects/${r.project_id}`} className="text-accent underline">{r.registered_name}</Link> : r.registered_name}</td>
                    <td className={tdCls}><StatusChip status={r.status} /></td>
                    <td className={`${tdCls} whitespace-nowrap tabular-nums`}>{dash(r.registration_date)}</td>
                    <td className={`${tdCls} whitespace-nowrap`}>{dash(r.district)}</td>
                    <td className={tdCls}>{r.role}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <SectionCard id="provenance" title="Provenance and history" description="Current source for each field, and the last 50 changes.">
        {p.provenance.length === 0 ? (
          <p className="text-sm text-ink-3">No sourced values yet.</p>
        ) : (
          <div className={tableWrapCls}>
            <table className={tableCls}>
              <caption className="sr-only">Field provenance</caption>
              <thead><tr>
                <th scope="col" className={thCls}>Field</th><th scope="col" className={thCls}>Method</th><th scope="col" className={thCls}>Confidence</th>
                <th scope="col" className={thCls}>Source</th><th scope="col" className={thCls}>Recorded</th>
              </tr></thead>
              <tbody className={tbodyCls}>
                {p.provenance.map((f, i) => (
                  <tr key={`${f.field_name}-${i}`}>
                    <td className={`${tdCls} font-mono text-xs`}>{f.field_name}</td>
                    <td className={tdCls}>{f.extraction_method ?? "Unavailable"}</td>
                    <td className={`${tdCls} whitespace-nowrap`}>{f.confidence}{f.confidence_score != null && <span className="tabular-nums text-ink-3"> ({Number(f.confidence_score).toFixed(2)})</span>}</td>
                    <td className={`${tdCls} min-w-56`}>
                      {f.source_name && <span className="font-medium">{f.source_name}: </span>}
                      {isUrl(f.source_ref) ? (
                        <a href={f.source_ref!} target="_blank" rel="noopener noreferrer" className="wrap-anywhere inline-flex items-center gap-1 text-accent underline">
                          {f.source_ref}<ArrowSquareOut size={16} aria-hidden className="shrink-0" /><span className="sr-only">(opens in a new tab)</span>
                        </a>
                      ) : <span className="wrap-anywhere">{f.source_ref}</span>}
                    </td>
                    <td className={`${tdCls} whitespace-nowrap tabular-nums text-ink-2`}>{f.retrieved_at}{f.email ? ` · ${f.email}` : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {p.history.length > 0 && (
          <div className={tableWrapCls}>
            <table className={tableCls}>
              <caption className="sr-only">Change history</caption>
              <thead><tr>
                <th scope="col" className={thCls}>When</th><th scope="col" className={thCls}>Field</th><th scope="col" className={thCls}>Old</th><th scope="col" className={thCls}>New</th><th scope="col" className={thCls}>Source</th>
              </tr></thead>
              <tbody className={tbodyCls}>
                {p.history.map((h, i) => (
                  <tr key={i}>
                    <td className={`${tdCls} whitespace-nowrap tabular-nums text-ink-2`}>{h.changed_at}{h.email ? ` · ${h.email}` : ""}</td>
                    <td className={`${tdCls} font-mono text-xs`}>{h.field}</td>
                    <td className={`${tdCls} wrap-anywhere text-ink-2`}>{dash(h.old_value)}</td>
                    <td className={`${tdCls} wrap-anywhere`}>{dash(h.new_value)}</td>
                    <td className={`${tdCls} wrap-anywhere text-ink-2`}>{dash(h.source)}</td>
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
