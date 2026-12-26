import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowSquareOut, Info } from "@/components/icons";
import type { PromoterRegistry as Promoter } from "@/lib/profile";
import { riskFlagLabel } from "@/lib/quality/labels";
import { linkInText, ProfileSection, ProvenanceLine, tdCls, thCls, Unavailable, ScrollArea } from "./shared";

const TYPE_LABEL: Record<string, string> = {
  company: "Company", llp: "Limited liability partnership", partnership: "Partnership firm", proprietorship: "Proprietorship",
  individual: "Individual", government: "Government body", trust: "Trust", society: "Society", other: "Other",
};

const REGISTRY_STATUS_NOTE: Record<string, string> = {
  pending: "Company registry details have not been captured yet. MCA data is CAPTCHA-gated, so it is added from a licensed source or by an editor.",
  not_found: "No matching company record was found on the company registry.",
  not_applicable: "Company registry data does not apply to this promoter type.",
  blocked: "The company registry could not be checked automatically; it is queued for manual review.",
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="border-b border-line py-3">
      <dt className="text-xs text-ink-2">{label}</dt>
      <dd className="mt-0.5 text-sm font-medium text-ink">{children}</dd>
    </div>
  );
}

function safeHttpUrl(u: string | null): string | null {
  if (!u) return null;
  const v = /^https?:\/\//i.test(u) ? u : `https://${u}`;
  try {
    const url = new URL(v);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Developer page: company registry, directors, builder group and neutral risk markers. */
export function PromoterRegistrySection({ p }: { p: Promoter }) {
  const website = safeHttpUrl(p.website);
  const hasRegistry = !!(p.cinOrLlpin || p.companyStatus || p.incorporationDate || p.registeredAddress || p.directors.length);
  const regSource = p.fieldProvenance.cin_or_llpin ?? p.fieldProvenance.company_status ?? p.provenance;
  const riskSource = p.fieldProvenance.risk_flags ?? regSource;
  return (
    <ProfileSection
      id="dev-registry"
      title="Company registry"
      aside={p.logo ? (
        // eslint-disable-next-line @next/next/no-img-element -- logo from local or S3 storage; rights checked (is_public)
        <img src={p.logo.url} alt={`${p.name} logo`} width={p.logo.width ?? undefined} height={p.logo.height ?? undefined} className="h-10 w-auto max-w-[160px] object-contain" />
      ) : undefined}
      provenance={<ProvenanceLine p={regSource} fallback={hasRegistry ? "company registry (fetch date not recorded)" : "not captured yet"} />}
    >
      {!hasRegistry && (
        <p className="mt-2 flex items-start gap-2 text-sm text-ink-2">
          <Info size={20} className="mt-0.5 shrink-0 text-ink-3" aria-hidden />
          <span>{REGISTRY_STATUS_NOTE[p.registryStatus] ?? REGISTRY_STATUS_NOTE.pending}</span>
        </p>
      )}
      <dl className="mt-1 grid gap-x-8 sm:grid-cols-2">
        <Row label="Promoter type">{p.promoterType ? TYPE_LABEL[p.promoterType] ?? p.promoterType : <Unavailable />}</Row>
        <Row label={p.promoterType === "llp" ? "LLPIN" : "CIN / LLPIN"}>{p.cinOrLlpin ? <span className="font-mono">{p.cinOrLlpin}</span> : <Unavailable />}</Row>
        <Row label="Company status">{p.companyStatus ?? <Unavailable />}</Row>
        <Row label="Incorporation date">{p.incorporationDate ? <span className="tabular-nums">{p.incorporationDate}</span> : <Unavailable />}</Row>
        <Row label="Registered address">{p.registeredAddress ?? <Unavailable />}</Row>
        <Row label="Website">
          {website ? (
            <a href={website} target="_blank" rel="noopener nofollow" className={`${linkInText} inline-flex items-center gap-1 break-all`}>
              {website.replace(/^https?:\/\//, "").replace(/\/$/, "")}
              <ArrowSquareOut size={16} aria-hidden />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          ) : (
            <Unavailable />
          )}
        </Row>
        {p.roc && <Row label="Registrar of Companies">{p.roc}</Row>}
      </dl>

      {p.directors.length > 0 && (
        <ScrollArea label="Current directors and designated partners (public registry data)" className="mt-4">
          <table className="w-full min-w-[420px] text-sm">
            <caption className="pb-1 text-left text-xs font-medium text-ink-2">Current directors and designated partners (public registry data)</caption>
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className={thCls}>Name</th>
                <th scope="col" className={thCls}>DIN</th>
                <th scope="col" className={thCls}>Designation</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {p.directors.map((d) => (
                <tr key={d.din}>
                  <th scope="row" className={`${tdCls} text-left font-medium text-ink`}>{d.name}</th>
                  <td className={`${tdCls} font-mono text-xs`}>{d.din}</td>
                  <td className={tdCls}>{d.designation ?? <Unavailable>Not recorded</Unavailable>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollArea>
      )}

      {p.group && (
        <div className="mt-4">
          <h3 className="text-sm font-semibold text-ink">Builder group: {p.group.name}</h3>
          {p.group.evidence.length > 0 ? (
            <>
              <p className="mt-1 text-xs text-ink-2">Why these entities are grouped:</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-ink">{p.group.evidence.map((e, i) => <li key={i}>{e}</li>)}</ul>
            </>
          ) : (
            <p className="mt-1 text-xs text-ink-2">Grouped by an editor; no linking evidence recorded yet.</p>
          )}
          {p.group.members.filter((m) => m.slug !== p.slug).length > 0 && (
            <p className="mt-2 text-sm text-ink-2">
              Other entities in the group:{" "}
              {p.group.members.filter((m) => m.slug !== p.slug).slice(0, 12).map((m, i, arr) => (
                <span key={m.slug}>
                  <Link href={`/developers/${m.slug}`} className={linkInText}>{m.name}</Link>
                  {i < arr.length - 1 ? ", " : ""}
                </span>
              ))}
            </p>
          )}
        </div>
      )}

      {(p.riskFlags.length > 0 || p.openCharges > 0) && (
        <div className="mt-4 rounded-md bg-surface-2 p-3">
          <h3 className="text-sm font-semibold text-ink">Registry notes</h3>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-ink">
            {p.riskFlags.map((f) => <li key={f}>{riskFlagLabel(f)}</li>)}
            {p.openCharges > 0 && !p.riskFlags.some((f) => /charge/i.test(f)) && <li>{p.openCharges} open charge{p.openCharges === 1 ? "" : "s"} (secured loans) registered</li>}
          </ul>
          <p className="mt-1 text-xs text-ink-3">
            These are factual markers from the company registry{riskSource ? ` (${riskSource.sourceName}${riskSource.fetchedAt ? `, ${riskSource.fetchedAt.slice(0, 10)}` : ""})` : ""}, not a judgement. Secured loans are normal in real estate.
          </p>
        </div>
      )}
    </ProfileSection>
  );
}
