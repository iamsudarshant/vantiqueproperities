/**
 * Data modules 1–16 and 20 of the project dossier (server components). Each takes one module from
 * getProjectDossier() and renders its data with citations, or MissingState with the reason. Existing profile
 * components are passed in as `children` and rendered under the module's own data.
 */
import type { ReactNode } from "react";
import { Badge } from "@/components/admin/Page";
import { formatInr } from "@/lib/format";
import { FORUM_LABEL } from "@/lib/legal/store";
import {
  Area, Band, citeFrom, CitationLine, DataCard, DossierModule, Facts, FileRef, fmtDate, fmtInt, fromModuleSource, linkCls, Missing, MissingState,
  MAHARERA_ASSESSMENT_LABEL, MAHARERA_ASSESSMENT_SHORT, pct, scrub, TableBox, tdCls, thCls, val, VerifyBadge, type Conflicts, type Modules, type Provenance,
} from "./primitives";
import { LockedValue } from "./locked";

type Ctx = { team: boolean; prov: Provenance; conflicts: Conflicts };
type Props<K extends keyof Modules> = Ctx & { m: Modules[K]; children?: ReactNode };

const yesNo = (v: boolean | null | undefined) => (v == null ? null : v ? "Yes" : "No");
const forum = (f: string) => FORUM_LABEL[f as keyof typeof FORUM_LABEL] ?? f.replace(/_/g, " ");
const REVIEW_TONE = { accepted: "verified", pending: "indicative", rejected: "neutral" } as const;
function ReviewBadge({ status }: { status: string | null | undefined }) {
  const s = (status ?? "pending") as keyof typeof REVIEW_TONE;
  return <Badge tone={REVIEW_TONE[s] ?? "neutral"}>{s === "accepted" ? "Reviewed" : s === "pending" ? "Pending review" : s}</Badge>;
}
const okBadge = (s: "verified" | "unverified" | "mixed" | "external") => <VerifyBadge status={fromModuleSource(s)} />;
const naBadge = <Badge>Not available</Badge>;
const aside = (m: { status: string; source?: "verified" | "unverified" | "mixed" | "external" }) => (m.status === "ok" && m.source ? okBadge(m.source) : naBadge);

/** "Some records from the source files await review": shown publicly instead of unreviewed complaints / cases. */
function HiddenPendingNote({ what }: { what: string }) {
  return (
    <p className="rounded-md bg-indicative-soft px-3 py-2 text-sm text-indicative-strong" data-hidden-pending>
      {what} found in the source files are awaiting review by our team and are not shown yet. This is not a sign of low risk.
    </p>
  );
}

/** Overview rows the public-access policy can lock (lib/access): the caller also strips their data. */
export type OverviewLocks = Partial<Record<"projectType" | "promoter" | "registrationDate" | "completion" | "totalUnits" | "riskBand" | "coverage", boolean>>;

/* 1 */
export function OverviewModule({ m, team, prov, conflicts, children, locked = {}, signInHref }: Props<"overview"> & { locked?: OverviewLocks; signInHref?: string }) {
  const d = m.status === "ok" ? m.data : null;
  const lockedValue = <LockedValue signInHref={signInHref} />;
  const row = (k: keyof OverviewLocks, label: string, v: ReactNode): [string, ReactNode] => [label, locked[k] ? lockedValue : v];
  // Locked risk rows are left out entirely (not even their labels are public).
  const riskRows: [string, ReactNode][] = d
    ? [
      ...(locked.riskBand ? [] : [["Overall risk band", d.riskBand ? <span key="b" className="inline-flex flex-wrap items-center gap-2"><Band band={d.riskBand} /><a href="#m-risk" className={`${linkCls} text-xs`}>See risk assessment</a></span> : <Missing>Not assessed yet</Missing>] as [string, ReactNode]]),
      ...(locked.coverage ? [] : [["Data coverage", d.coverage != null ? pct(d.coverage) : null] as [string, ReactNode]]),
    ]
    : [];
  return (
    <DossierModule n={1} id="m-overview" title="Overview" description={locked.riskBand ? "Registration, status and key dates." : "Registration, status and key dates, with the overall risk band."} aside={aside(m)}>
      {d ? (
        <DataCard>
          <Facts
            rows={[
              ["Registered name", d.registeredName],
              ["MahaRERA registration", <span key="r" className="font-mono">{d.reraId}</span>],
              ["Status on the MahaRERA page", d.pageStatus],
              row("projectType", "Project type", d.projectType),
              row("promoter", "Promoter", d.promoter),
              row("registrationDate", "Registration date", fmtDate(d.registrationDate)),
              row("completion", "Original completion", fmtDate(d.originalCompletion)),
              row("completion", "Revised completion", fmtDate(d.revisedCompletion)),
              row("totalUnits", "Total units (registry)", fmtInt(d.totalUnits)),
              ...riskRows,
            ]}
          />
          <CitationLine team={team} cites={citeFrom(prov, conflicts, ["rera_project_details"], ["project_status_text", "original_completion", "revised_completion"])} fallback="MahaRERA registry (AskRera snapshot) and the MahaRERA project page" fallbackStatus="external" />
        </DataCard>
      ) : (
        <MissingState reason={m.status === "missing" ? m.reason : null} />
      )}
      {children}
    </DossierModule>
  );
}

/* 2 */
const FILE_STATUS: Record<string, { tone: "verified" | "indicative" | "danger" | "neutral" | "info"; label: string }> = {
  processed: { tone: "verified", label: "Processed" }, manual_review: { tone: "indicative", label: "Manual verification" }, failed: { tone: "danger", label: "Failed" },
  duplicate: { tone: "neutral", label: "Duplicate" }, new: { tone: "info", label: "Not processed yet" }, skipped: { tone: "neutral", label: "Skipped" }, missing: { tone: "danger", label: "Missing" },
};
export function FileStatusBadge({ status }: { status: string }) {
  const s = FILE_STATUS[status] ?? { tone: "neutral" as const, label: status };
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

/* 3 */
export function LandModule({ m, team, prov, conflicts, children }: Props<"land">) {
  return (
    <DossierModule n={2} id="m-land" title="Land & ownership" description="Areas are shown in sq m as filed (2 dp) and in sq ft (× 10.7639)." aside={aside(m)}>
      {m.status === "ok" ? (
        <DataCard>
          <Facts
            rows={[
              ["CTS / survey number", m.data.ctsSurveyNo],
              ["Landowner type", m.data.landownerTypes],
              ["Land area", <Area key="a" v={m.data.landArea} />],
              ["Approved layout area", <Area key="b" v={m.data.approvedLayoutArea} />],
              ["Permissible built-up area", <Area key="c" v={m.data.permissibleBuiltup} />],
              ["Sanctioned built-up area", <Area key="d" v={m.data.sanctionedBuiltup} />],
              ["Recreational open space", <Area key="e" v={m.data.rgOpenSpace} />],
              ["Boundaries", (["north", "south", "east", "west"] as const).some((k) => m.data.boundaries[k]) ? (
                <ul key="bd" className="space-y-0.5 font-normal">
                  {(["north", "south", "east", "west"] as const).map((k) => <li key={k}><span className="text-ink-2">{k[0].toUpperCase() + k.slice(1)}:</span> {val(m.data.boundaries[k])}</li>)}
                </ul>
              ) : null],
              ["Conveyance: legal entity", m.data.conveyance.legalEntity],
              ["Conveyance: society", m.data.conveyance.legalSociety],
            ]}
          />
          {m.data.landowners.length > 0 && (
            <>
              <h3 className="mt-4 text-sm font-semibold text-ink">Landowners on the MahaRERA page</h3>
              <TableBox label="Landowners">
                <table className="w-full min-w-[480px] border-separate border-spacing-0 text-sm">
                  <thead><tr><th scope="col" className={thCls}>Name</th><th scope="col" className={thCls}>Land-owner type</th><th scope="col" className={thCls}>Share type</th></tr></thead>
                  <tbody>{m.data.landowners.map((l, i) => <tr key={i}><td className={tdCls}>{l.name}</td><td className={tdCls}>{val(l.type)}</td><td className={tdCls}>{val(l.share)}</td></tr>)}</tbody>
                </table>
              </TableBox>
            </>
          )}
          <CitationLine team={team} cites={citeFrom(prov, conflicts, ["rera_project_details"], ["cts_survey_no", "land_area_sqm", "approved_layout_area_sqm", "permissible_builtup_sqm", "sanctioned_builtup_sqm", "rg_open_space_sqm", "landowner_types", "boundary_east", "boundary_west", "boundary_north", "boundary_south", "conveyance_legal_entity", "conveyance_legal_society"])} fallbackStatus={fromModuleSource(m.source)} />
        </DataCard>
      ) : (
        <MissingState reason={m.reason} />
      )}
      {children}
    </DossierModule>
  );
}

/* 4 */
export function AddressModule({ m, team, prov, conflicts, children }: Props<"address">) {
  return (
    <DossierModule n={3} id="m-address" title="Address & map" aside={aside(m)}>
      {m.status === "ok" ? (
        <DataCard>
          <Facts
            rows={[
              ["Address (as filed)", m.data.addressLine],
              ["Street", m.data.street],
              ["Locality", m.data.locality],
              ["Village", m.data.village],
              ["Taluka", m.data.taluka],
              ["District", m.data.district],
              ["Pincode", m.data.pincode],
              ["Coordinates printed on the MahaRERA page", m.data.pageCoordinates ? <span key="c" className="tabular-nums">{m.data.pageCoordinates.lat.toFixed(5)}, {m.data.pageCoordinates.lng.toFixed(5)}</span> : null],
              ["Map pin", m.data.mapLocation ? <span key="p" className="tabular-nums">{m.data.mapLocation.lat.toFixed(5)}, {m.data.mapLocation.lng.toFixed(5)} <span className="font-normal text-ink-2">({m.data.mapLocation.status === "verified" ? "verified" : "indicative"})</span></span> : <Missing>Location pending review</Missing>],
            ]}
          />
          <CitationLine team={team} cites={citeFrom(prov, conflicts, ["rera_project_details"], ["address_line", "street", "locality", "village", "taluka", "district", "pincode", "latitude", "longitude"])} fallbackStatus={fromModuleSource(m.source)} />
        </DataCard>
      ) : (
        <MissingState reason={m.reason} />
      )}
      {children}
    </DossierModule>
  );
}

/* 5 */
export function PromoterModule({ m, team, prov, conflicts, children }: Props<"promoter">) {
  return (
    <DossierModule n={4} id="m-promoter" title="Promoter & directors" aside={aside(m)}>
      {m.status === "ok" ? (
        <DataCard>
          <Facts rows={[
            ["Promoter", m.data.name], ["Promoter type", m.data.type],
            ["CIN / LLPIN", m.data.cinOrLlpin ? <span key="c" className="font-mono text-xs">{m.data.cinOrLlpin}</span> : null],
            ["GSTIN", m.data.gstin ? <span key="g" className="font-mono text-xs">{m.data.gstin}</span> : null],
          ]} />
          <h3 className="mt-4 text-sm font-semibold text-ink">Directors / partners on the MahaRERA page</h3>
          {m.data.persons.length ? (
            <TableBox label="Directors and partners">
              <table className="w-full min-w-[420px] border-separate border-spacing-0 text-sm">
                <thead><tr><th scope="col" className={thCls}>Name</th><th scope="col" className={thCls}>Designation</th><th scope="col" className={thCls}>DIN</th></tr></thead>
                <tbody>{m.data.persons.map((p, i) => <tr key={i}><td className={tdCls}>{p.name}</td><td className={tdCls}>{val(p.designation)}</td><td className={`${tdCls} font-mono text-xs`}>{val(p.din)}</td></tr>)}</tbody>
              </table>
            </TableBox>
          ) : <p className="mt-1 text-sm"><Missing>No directors listed in the source file.</Missing></p>}
          {m.data.agents.length > 0 && (
            <>
              <h3 className="mt-4 text-sm font-semibold text-ink">Registered agents for this project</h3>
              <ul className="mt-1 divide-y divide-line text-sm">
                {m.data.agents.map((a, i) => <li key={i} className="py-1.5 text-ink">{a.name}{a.reraNo && <span className="ml-2 font-mono text-xs text-ink-2">{a.reraNo}</span>}{a.type && <span className="ml-2 text-xs text-ink-3">{a.type}</span>}</li>)}
              </ul>
            </>
          )}
          <CitationLine team={team} cites={citeFrom(prov, conflicts, ["rera_promoter_persons", "rera_project_details"], undefined).filter((c) => c.label)} fallback="MahaRERA registry and the MahaRERA page" fallbackStatus="mixed" />
        </DataCard>
      ) : (
        <MissingState reason={m.reason} />
      )}
      {children}
    </DossierModule>
  );
}

/* 6 */
export function BuildingModule({ m, team, prov, conflicts, children }: Props<"building">) {
  return (
    <DossierModule n={5} id="m-building" title="Building & construction" aside={aside(m)}>
      {m.status === "ok" ? (
        <DataCard>
          <TableBox label="Buildings">
            <table className="w-full min-w-[640px] border-separate border-spacing-0 text-sm tabular-nums">
              <thead><tr>{["Building", "Wing", "Sanctioned floors", "Habitable floors", "Residential", "Non-residential", "Total units", "CC issued up to"].map((h, i) => <th key={h} scope="col" className={`${thCls} ${i >= 2 && i <= 6 ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
              <tbody>
                {m.data.map((b, i) => (
                  <tr key={i}>
                    <td className={tdCls}>{val(b.name)}</td><td className={tdCls}>{val(b.wing)}</td>
                    {[b.sanctionedFloors, b.habitableFloors, b.residentialUnits, b.nonResidentialUnits, b.totalUnits].map((n, j) => <td key={j} className={`${tdCls} text-right`}>{val(fmtInt(n))}</td>)}
                    <td className={tdCls}>{val(b.ccIssuedUpto)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableBox>
          <CitationLine team={team} cites={citeFrom(prov, conflicts, ["rera_buildings"])} fallbackStatus={fromModuleSource(m.source)} />
        </DataCard>
      ) : (
        <MissingState reason={m.reason} />
      )}
      {children}
    </DossierModule>
  );
}

/* 7 */
export function UnitsModule({ m, team, prov, conflicts, children }: Props<"units">) {
  return (
    <DossierModule n={6} id="m-units" title="Apartments & units" description="Carpet areas in sq m as filed (2 dp) and sq ft." aside={aside(m)}>
      {m.status === "ok" ? (
        <DataCard>
          {m.data.types.length > 0 ? (
            <TableBox label="Apartment types">
              <table className="w-full min-w-[560px] border-separate border-spacing-0 text-sm tabular-nums">
                <thead><tr><th scope="col" className={thCls}>Building</th><th scope="col" className={thCls}>Type</th><th scope="col" className={`${thCls} text-right`}>Carpet area</th><th scope="col" className={`${thCls} text-right`}>Units</th><th scope="col" className={`${thCls} text-right`}>Booked</th></tr></thead>
                <tbody>
                  {m.data.types.map((u, i) => (
                    <tr key={i}><td className={tdCls}>{val(u.building)}</td><td className={tdCls}>{val(u.type)}</td><td className={`${tdCls} text-right`}><Area v={u.carpetArea} /></td><td className={`${tdCls} text-right`}>{val(fmtInt(u.count))}</td><td className={`${tdCls} text-right`}>{val(fmtInt(u.booked))}</td></tr>
                  ))}
                </tbody>
              </table>
            </TableBox>
          ) : <p className="text-sm"><Missing>No apartment-type table in the source file.</Missing></p>}
          {m.data.perBuilding.length > 0 && (
            <>
              <h3 className="mt-4 text-sm font-semibold text-ink">Units per building</h3>
              <ul className="mt-1 divide-y divide-line text-sm">
                {m.data.perBuilding.map((b, i) => <li key={i} className="flex justify-between gap-3 py-1.5"><span>{b.building ?? "Building"}{b.wing && b.wing !== "NA" ? ` · ${b.wing}` : ""}</span><span className="tabular-nums">{fmtInt(b.total)} total ({fmtInt(b.residential) ?? "—"} residential)</span></li>)}
              </ul>
            </>
          )}
          <CitationLine team={team} cites={citeFrom(prov, conflicts, ["rera_unit_types"])} fallbackStatus={fromModuleSource(m.source)} />
        </DataCard>
      ) : (
        <MissingState reason={m.reason} />
      )}
      {children}
    </DossierModule>
  );
}

/* 8 */
export function ParkingModule({ m, team, prov, conflicts, children }: Props<"parking">) {
  return (
    <DossierModule n={7} id="m-parking" title="Parking" aside={aside(m)}>
      {m.status === "ok" ? (
        <DataCard>
          <TableBox label="Parking">
            <table className="w-full min-w-[520px] border-separate border-spacing-0 text-sm tabular-nums">
              <thead><tr><th scope="col" className={thCls}>Building</th><th scope="col" className={thCls}>Type</th>{["Two-wheeler", "Four-wheeler", "Total", "Allotted"].map((h) => <th key={h} scope="col" className={`${thCls} text-right`}>{h}</th>)}</tr></thead>
              <tbody>{m.data.map((p, i) => <tr key={i}><td className={tdCls}>{val(p.building)}</td><td className={tdCls}>{val(p.type)}</td>{[p.twoWheeler, p.fourWheeler, p.total, p.allotted].map((n, j) => <td key={j} className={`${tdCls} text-right`}>{val(fmtInt(n))}</td>)}</tr>)}</tbody>
            </table>
          </TableBox>
          <CitationLine team={team} cites={citeFrom(prov, conflicts, ["rera_parking"])} fallbackStatus={fromModuleSource(m.source)} />
        </DataCard>
      ) : (
        <MissingState reason={m.reason} />
      )}
      {children}
    </DossierModule>
  );
}

/* 11 + 12 */
type CaseRow = { id: number; caseNo: string; date: string | null; parties: string | null; status: string | null; note: string | null; reviewStatus: string; file: { fileId: number } | null };
function CaseTable({ rows, label, team }: { rows: CaseRow[]; label: string; team: boolean }) {
  return (
    <TableBox label={label}>
      <table className="w-full min-w-[640px] border-separate border-spacing-0 text-sm">
        <thead><tr><th scope="col" className={thCls}>Case no.</th><th scope="col" className={thCls}>Date</th><th scope="col" className={thCls}>Parties</th><th scope="col" className={thCls}>Status</th><th scope="col" className={thCls}>Source</th>{team && <th scope="col" className={thCls}>Review</th>}</tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className={`${tdCls} font-mono text-xs`}>{r.caseNo}</td>
              <td className={`${tdCls} tabular-nums`}>{val(fmtDate(r.date))}</td>
              <td className={`${tdCls} wrap-anywhere`}>{val(r.parties)}{r.note && <span className="block text-xs text-ink-3">{scrub(r.note)}</span>}</td>
              <td className={tdCls}>{val(r.status)}</td>
              <td className={tdCls}><FileRef file={r.file} team={team} /></td>
              {team && <td className={tdCls}><ReviewBadge status={r.reviewStatus} /></td>}
            </tr>
          ))}
        </tbody>
      </table>
    </TableBox>
  );
}

export function ComplaintsModule({ m, team }: Props<"complaints">) {
  return (
    <DossierModule n={8} id="m-complaints" title="Complaints & MahaRERA orders" description="Complaints listed on the MahaRERA page. Shown publicly only after review by our team." aside={aside(m)}>
      {m.status === "ok" ? (
        <DataCard>
          {m.data.hiddenPending && <HiddenPendingNote what="Complaints" />}
          {m.data.rows.length > 0 ? <CaseTable rows={m.data.rows} label="MahaRERA complaints" team={team} /> : !m.data.hiddenPending && <p className="text-sm text-ink">The MahaRERA page in the source file lists no complaints.</p>}
          {m.data.nonCompliance.length > 0 && (
            <>
              <h3 className="mt-4 text-sm font-semibold text-ink">Non-compliance applications (order not complied with)</h3>
              <TableBox label="Non-compliance applications">
                <table className="w-full min-w-[480px] border-separate border-spacing-0 text-sm">
                  <thead><tr><th scope="col" className={thCls}>Complaint no.</th><th scope="col" className={thCls}>Applied on</th><th scope="col" className={thCls}>Order (if any)</th></tr></thead>
                  <tbody>{m.data.nonCompliance.map((n, i) => <tr key={i}><td className={`${tdCls} font-mono text-xs`}>{val(n.complaintNo)}</td><td className={`${tdCls} tabular-nums`}>{val(fmtDate(n.appliedOn))}</td><td className={tdCls}>{n.order ? scrub(n.order) : <Missing>No order yet</Missing>}</td></tr>)}</tbody>
                </table>
              </TableBox>
            </>
          )}
          <CitationLine team={team} cites={[]} fallback={`complaints table: ${MAHARERA_ASSESSMENT_LABEL}`} fallbackStatus={m.data.pendingReview ? "review" : "unverified"} />
        </DataCard>
      ) : (
        <MissingState reason={m.reason} />
      )}
    </DossierModule>
  );
}

export function AppealsModule({ m, team }: Props<"appeals">) {
  return (
    <DossierModule n={9} id="m-appeals" title="Appeals & tribunal" description="Appeals before the Maharashtra Real Estate Appellate Tribunal, as listed on the MahaRERA page." aside={aside(m)}>
      {m.status === "ok" ? (
        <DataCard>
          {m.data.hiddenPending && <HiddenPendingNote what="Appeals" />}
          {m.data.rows.length > 0 ? <CaseTable rows={m.data.rows} label="Appeals" team={team} /> : !m.data.hiddenPending && <p className="text-sm text-ink">The MahaRERA page in the source file lists no appeals.</p>}
          <CitationLine team={team} cites={[]} fallback={`appeals table: ${MAHARERA_ASSESSMENT_LABEL}`} fallbackStatus={m.data.pendingReview ? "review" : "unverified"} />
        </DataCard>
      ) : (
        <MissingState reason={m.reason} />
      )}
    </DossierModule>
  );
}

/* 13 */
export function LegalRecordsModule({ m, team, children }: Props<"legalRecords">) {
  return (
    <DossierModule n={10} id="m-legal" title="Legal & court records" aside={aside(m)}>
      {m.status === "ok" ? (
        <DataCard>
          <Facts cols={1} rows={[["Litigation declared by the promoter on the MahaRERA page", yesNo(m.data.litigationDeclared)]]} />
          {m.data.hiddenPending && <div className="mt-3"><HiddenPendingNote what="Court cases" /></div>}
          {m.data.rows.length > 0 && (
            <ul className="mt-3 divide-y divide-line text-sm">
              {m.data.rows.map((r) => (
                <li key={r.id} className="py-2.5">
                  <p className="text-ink"><span className="font-medium">{forum(r.forum)}</span>: case <span className="font-mono text-xs">{r.caseNo}</span>{r.caseType ? ` (${r.caseType})` : ""}{r.status ? `; status as recorded: ${r.status}` : ""}</p>
                  {r.summary && <p className="mt-0.5 text-ink-2">{scrub(r.summary)}</p>}
                  <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-ink-3">
                    Source: {r.sourceUrl && /^https?:/.test(r.sourceUrl) ? <a href={r.sourceUrl} target="_blank" rel="noopener nofollow" className={linkCls}>official record</a> : <FileRef file={r.file} team={team} />}
                    {team && <ReviewBadge status={r.reviewStatus} />}
                  </p>
                </li>
              ))}
            </ul>
          )}
          {m.data.courtSearches.length > 0 && (
            <>
              <h3 className="mt-4 text-sm font-semibold text-ink">Court-record searches recorded by our team</h3>
              <ul className="mt-1 divide-y divide-line text-sm">
                {m.data.courtSearches.map((c, i) => (
                  <li key={i} className="py-2">
                    <p className="text-ink">{c.title}</p>
                    {c.detail && <p className="mt-0.5 whitespace-pre-line text-ink-2">{c.detail}</p>}
                    <p className="mt-0.5 text-xs text-ink-3">Source: {c.sourceUrl ? <a href={c.sourceUrl} target="_blank" rel="noopener nofollow" className={linkCls}>{c.sourceName}</a> : c.sourceName}{c.fetchedAt ? `, searched ${fmtDate(c.fetchedAt)}` : ""}</p>
                  </li>
                ))}
              </ul>
            </>
          )}
          {m.data.findings.length > 0 && (
            <>
              <h3 className="mt-4 text-sm font-semibold text-ink">Legal history & research findings</h3>
              <ul className="mt-1 divide-y divide-line text-sm">
                {m.data.findings.map((f) => (
                  <li key={f.id} className="py-2.5">
                    <p className="flex flex-wrap items-center gap-2 text-ink">
                      <span className="font-medium">{f.title}</span>
                      {f.adverse && <Badge tone={["high", "critical"].includes(f.severity) ? "danger" : "indicative"}>{f.severity === "info" ? "Note" : `${f.severity[0].toUpperCase()}${f.severity.slice(1)} risk`}</Badge>}
                      {team && <ReviewBadge status={f.reviewStatus} />}
                    </p>
                    {f.detail && <p className="mt-0.5 whitespace-pre-line text-ink-2">{scrub(f.detail)}</p>}
                    <p className="mt-0.5 text-xs text-ink-3">Source: {f.sourceUrl && /^https?:/.test(f.sourceUrl) ? <a href={f.sourceUrl} target="_blank" rel="noopener nofollow" className={linkCls}>{f.sourceName}</a> : f.sourceName}{f.fetchedAt ? `, ${fmtDate(f.fetchedAt)}` : ""}</p>
                  </li>
                ))}
              </ul>
            </>
          )}
          {m.data.screenedSources.length > 0 && (
            <p className="mt-3 text-xs text-ink-3">Promoter screened against: {m.data.screenedSources.map((s) => `${s.source} (${fmtDate(s.checkedAt) ?? "date not recorded"})`).join(", ")}.</p>
          )}
          {m.data.rows.length === 0 && m.data.courtSearches.length === 0 && m.data.findings.length === 0 && !m.data.hiddenPending && (
            <p className="mt-3 text-sm text-ink-2">No court-record search has been recorded yet (eCourts, Bombay High Court, NCLT, consumer forums are searched by hand).</p>
          )}
          <CitationLine team={team} cites={[]} fallback="MahaRERA page (litigation declaration); court and tribunal records as linked" fallbackStatus="external" />
        </DataCard>
      ) : (
        <MissingState reason={m.reason} hint="No court-record search has been recorded yet." />
      )}
      {children}
    </DossierModule>
  );
}

/* 14 */
export function InsolvencyModule({ m, team }: Props<"insolvency">) {
  return (
    <DossierModule n={11} id="m-insolvency" title="Insolvency & financial risk" description="IBBI / NCLT records matched to the promoter, and MCA charges on the promoter company." aside={aside(m)}>
      {m.status === "ok" ? (
        <DataCard>
          {m.data.records.length ? (
            <ul className="divide-y divide-line text-sm">
              {m.data.records.map((r, i) => (
                <li key={i} className="py-2">
                  <span className="font-medium text-ink">{forum(r.forum)}</span> · <span className="font-mono text-xs">{r.caseNo}</span>{r.caseType ? ` · ${r.caseType}` : ""}{r.status ? ` · ${r.status}` : ""}
                  {r.sourceUrl && <> · <a href={r.sourceUrl} target="_blank" rel="noopener nofollow" className={linkCls}>source</a></>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-ink">No IBBI / NCLT record matched to the promoter{m.data.screened.length ? ` in ${m.data.screened.map((s) => `${s.source} (checked ${fmtDate(s.checkedAt) ?? "date not recorded"})`).join(", ")}` : ""}.</p>
          )}
          <h3 className="mt-4 text-sm font-semibold text-ink">MCA charges on the promoter company</h3>
          {m.data.charges.length ? (
            <TableBox label="MCA charges">
              <table className="w-full min-w-[480px] border-separate border-spacing-0 text-sm tabular-nums">
                <thead><tr><th scope="col" className={thCls}>Charge</th><th scope="col" className={thCls}>Lender / source</th><th scope="col" className={`${thCls} text-right`}>Amount</th><th scope="col" className={thCls}>Date</th><th scope="col" className={thCls}>Status</th></tr></thead>
                <tbody>{m.data.charges.map((c, i) => <tr key={i}><td className={`${tdCls} font-mono text-xs`}>{val(c.chargeId)}</td><td className={`${tdCls} wrap-anywhere`}>{val(c.lender)}</td><td className={`${tdCls} text-right`}>{c.amount ? formatInr(c.amount) : <Missing>—</Missing>}</td><td className={tdCls}>{val(fmtDate(c.createdOn))}</td><td className={tdCls}>{String(c.chargeId ?? "").endsWith(":nil") ? "None open (manual check)" : c.status}</td></tr>)}</tbody>
              </table>
            </TableBox>
          ) : <p className="mt-1 text-sm"><Missing>MCA charges not captured yet (the MCA portal is checked by hand).</Missing></p>}
          <CitationLine team={team} cites={[]} fallback="IBBI public announcements and NCLT orders (automated match); MCA index of charges (manual check)" fallbackStatus="external" />
        </DataCard>
      ) : (
        <MissingState reason={m.reason} />
      )}
    </DossierModule>
  );
}

/* 16 */
export function LocationIntelModule({ m, team, children }: Props<"locationIntelligence">) {
  return (
    <DossierModule n={12} id="m-location" title="Location intelligence" aside={aside(m)}>
      {m.status === "ok" ? (
        <DataCard>
          <Facts rows={[
            ["Location status", m.data.status === "verified" ? "Verified" : m.data.status === "geocoded" ? "Indicative (reviewed)" : "Pending review"],
            ["Coastal regulation zone (CRZ)", <Missing key="crz">Not available (no open layer yet)</Missing>],
            ["Flood risk", <Missing key="fl">Not available (no open layer yet)</Missing>],
          ]} />
          {m.data.candidates.length > 0 && (
            <>
              <h3 className="mt-4 text-sm font-semibold text-ink">Location candidates</h3>
              <ul className="mt-1 divide-y divide-line text-sm">
                {m.data.candidates.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-baseline justify-between gap-2 py-1.5">
                    <span className="tabular-nums">{c.lat.toFixed(5)}, {c.lng.toFixed(5)} <span className="text-ink-2">· {c.method === "maharera_screenshot" ? "MahaRERA coordinates" : c.method.replace(/_/g, " ")} · score {c.score.toFixed(2)}</span></span>
                    <Badge tone={c.status === "approved" ? "verified" : c.status === "rejected" ? "neutral" : "indicative"}>{c.status}</Badge>
                  </li>
                ))}
              </ul>
            </>
          )}
          {m.data.checks.length > 0 && (
            <>
              <h3 className="mt-4 text-sm font-semibold text-ink">Coordinate checks</h3>
              <ul className="mt-1 space-y-1 text-sm">{m.data.checks.map((c, i) => <li key={i}><span className="text-ink">{c.title}</span>{c.detail && <span className="text-ink-2"> · {scrub(c.detail)}</span>}</li>)}</ul>
            </>
          )}
          <CitationLine team={team} cites={[]} fallback={`${MAHARERA_ASSESSMENT_SHORT} (coordinates), OpenStreetMap and editor review`} fallbackStatus="external" />
        </DataCard>
      ) : (
        <MissingState reason={m.reason} />
      )}
      {children}
    </DossierModule>
  );
}

/* 20 */
export function SourcesAuditModule({ m, team, children }: Props<"sourcesAudit">) {
  if (m.status !== "ok") return <DossierModule n={16} id="m-sources" title="Sources & audit history"><MissingState reason={m.reason} />{children}</DossierModule>;
  const d = m.data;
  const openConflicts = d.conflicts.filter((c) => c.resolution == null);
  return (
    <DossierModule n={16} id="m-sources" title="Sources & audit history" description="Where every current value came from, open conflicts between sources (both values kept), and the change history."
      aside={<Badge tone={openConflicts.length ? "indicative" : "neutral"}>{openConflicts.length} open conflict{openConflicts.length === 1 ? "" : "s"}</Badge>}>
      <DataCard>
        {d.provenance.length === 0 && d.conflicts.length === 0 && d.history.length === 0 && d.findings.length === 0 ? (
          <MissingState hint="No field-level provenance has been recorded for this registration from the source files." />
        ) : (
          <div className="space-y-3">
            <details className="group">
              <summary className="tap cursor-pointer rounded-sm py-1 text-sm font-semibold text-ink">Field provenance ({d.provenance.length})</summary>
              <div className="mt-2">
                <TableBox label="Field provenance">
                  <table className="w-full min-w-[640px] border-separate border-spacing-0 text-xs tabular-nums">
                    <thead><tr><th scope="col" className={thCls}>Field</th><th scope="col" className={thCls}>Source</th><th scope="col" className={thCls}>Evidence</th><th scope="col" className={`${thCls} text-right`}>Confidence</th><th scope="col" className={thCls}>Recorded</th></tr></thead>
                    <tbody>
                      {d.provenance.map((p, i) => (
                        <tr key={i}>
                          <td className={`${tdCls} font-mono`}>{p.entity.replace(/^rera_/, "")}.{p.field}</td>
                          <td className={tdCls}>{p.file || p.sourceType === "project_file" ? MAHARERA_ASSESSMENT_SHORT : scrub(p.sourceName ?? p.sourceType)}</td>
                          <td className={tdCls}>{p.file ? <FileRef file={p.file} team={team} /> : <Missing>—</Missing>}</td>
                          <td className={`${tdCls} text-right`}>{typeof p.confidence === "number" ? p.confidence.toFixed(2) : val(p.confidence)}</td>
                          <td className={tdCls}>{val(fmtDate(p.retrievedAt))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableBox>
              </div>
            </details>
            <details className="group" open={openConflicts.length > 0 && openConflicts.length <= 10}>
              <summary className="tap cursor-pointer rounded-sm py-1 text-sm font-semibold text-ink">Conflicts between sources ({d.conflicts.length})</summary>
              {d.conflicts.length ? (
                <ul className="mt-2 divide-y divide-line text-sm">
                  {d.conflicts.map((c) => (
                    <li key={c.id} className="py-2">
                      <p className="wrap-anywhere font-mono text-xs text-ink-2">{c.entity}.{c.field}</p>
                      <p className="mt-0.5 wrap-anywhere"><span className="text-ink-2">{scrub(c.sourceA)}:</span> {val(scrub(c.valueA))}</p>
                      <p className="wrap-anywhere"><span className="text-ink-2">{scrub(c.sourceB)}:</span> {val(scrub(c.valueB))}</p>
                      <p className="mt-0.5 text-xs">{c.resolution ? <Badge tone="verified">Resolved: {c.resolution}</Badge> : <Badge tone="indicative">Open: both values kept</Badge>}</p>
                    </li>
                  ))}
                </ul>
              ) : <p className="mt-1 text-sm text-ink-2">No conflicts logged.</p>}
            </details>
            <details className="group">
              <summary className="tap cursor-pointer rounded-sm py-1 text-sm font-semibold text-ink">Change history ({d.history.length})</summary>
              {d.history.length ? (
                <ul className="mt-2 space-y-1 text-xs text-ink-2">
                  {d.history.map((h, i) => <li key={i} className="wrap-anywhere"><span className="tabular-nums">{fmtDate(h.changedAt)}</span> · <span className="font-mono">{h.field}</span>: {scrub(h.oldValue) ?? "none"} → <span className="font-medium text-ink">{scrub(h.newValue) ?? "none"}</span> ({scrub(h.source)})</li>)}
                </ul>
              ) : <p className="mt-1 text-sm text-ink-2">No changes recorded.</p>}
            </details>
            {d.findings.length > 0 && (
              <details className="group">
                <summary className="tap cursor-pointer rounded-sm py-1 text-sm font-semibold text-ink">External research findings ({d.findings.length})</summary>
                <ul className="mt-2 divide-y divide-line text-sm">
                  {d.findings.map((f) => (
                    <li key={f.id} className="py-2">
                      <p className="text-ink">{f.title} <span className="text-xs text-ink-3">({f.nature}, severity {f.severity})</span></p>
                      {f.detail && <p className="mt-0.5 whitespace-pre-line text-ink-2">{scrub(f.detail)}</p>}
                      <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-ink-3">Source: {f.sourceUrl ? <a href={f.sourceUrl} target="_blank" rel="noopener nofollow" className={linkCls}>{f.sourceName}</a> : f.sourceName}{f.fetchedAt ? `, ${fmtDate(f.fetchedAt)}` : ""}{team && <ReviewBadge status={f.reviewStatus} />}</p>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </DataCard>
      {children}
    </DossierModule>
  );
}

/* Reference documents (team only, migration 047) */
export type ReferenceDoc = { id: number; fileId: number; category: string; title: string; date: string | null; summary: string | null; ext: string };
const REF_DOC_GROUP: Record<string, string> = {
  litigation: "Litigation & court orders", title: "Title & land", approval: "Approvals (IOD / CC / OC)", declaration: "Promoter declarations",
  progress: "Progress certificates", agreement: "Agreements", technical: "Technical & area statements", other: "Other",
};
/** Original source documents catalogued for this registration. Rendered only for signed-in staff; links open the
 *  audited file viewer, which itself refuses anyone below agent. */
export function ReferenceDocs({ docs, team }: { docs: ReferenceDoc[]; team: boolean }) {
  if (!team || docs.length === 0) return null;
  const groups = Object.keys(REF_DOC_GROUP).map((k) => [k, docs.filter((d) => d.category === k)] as const).filter(([, g]) => g.length > 0);
  return (
    <div className="mt-6 rounded-md border border-line-strong/70 bg-surface-2 px-4 py-3" data-reference-docs>
      <h3 className="text-sm font-semibold text-ink">Reference documents <span className="ml-1 text-xs font-normal text-ink-3">(team only, {docs.length})</span></h3>
      {groups.map(([k, g]) => (
        <div key={k} className="mt-3">
          <p className="text-xs font-medium uppercase tracking-wide text-ink-3">{REF_DOC_GROUP[k]}</p>
          <ul className="mt-1 divide-y divide-line text-sm">
            {g.map((d) => (
              <li key={d.id} className="py-1.5">
                <a href={`/api/admin/dd/files/${d.fileId}`} target="_blank" rel="noopener" className={linkCls}>{d.title}</a>
                <span className="ml-2 text-xs text-ink-3">{[fmtDate(d.date), d.ext.replace(".", "").toUpperCase()].filter(Boolean).join(" · ")}</span>
                {d.summary && <p className="mt-0.5 text-xs text-ink-2">{d.summary}</p>}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
