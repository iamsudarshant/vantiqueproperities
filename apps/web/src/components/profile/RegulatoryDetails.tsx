import type { ReactNode } from "react";
import type { ProfileDetails, Provenance } from "@/lib/profile";
import { encumbranceLabel, formatArea, litigationDeclaredLabel } from "@/lib/quality/labels";
import { ProfileSection, ProvenanceLine, ReraHeading, Unavailable, type HeadingLevel } from "./shared";

function Row({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="border-b border-line py-3">
      <dt className="text-xs text-ink-2">{label}</dt>
      <dd className="mt-0.5 text-sm font-medium text-ink">{children}</dd>
      {hint && <dd className="mt-0.5 text-xs text-ink-3">{hint}</dd>}
    </div>
  );
}

const area = (v: number | null) => (v == null ? <Unavailable /> : formatArea(v));

/**
 * "Regulatory details" from the MahaRERA project page (rera_project_details).
 * `completion` gives the registry's original and revised dates so the extension line can be explained.
 */
export function RegulatoryDetails({ details, completion, provenance, headingLevel }: {
  headingLevel?: HeadingLevel;
  details: ProfileDetails[];
  completion: Record<string, { original: string | null; revised: string | null }>;
  provenance: Provenance | null | undefined;
}) {
  if (!details.length) return null;
  const many = details.length > 1;
  return (
    <ProfileSection level={headingLevel} id="regulatory" title="Regulatory details" provenance={<ProvenanceLine p={provenance} fallback="MahaRERA project page (capture date not recorded)" note="Verify on the official MahaRERA portal before relying on these values." />}>
      {details.map((d) => {
        const b = d.boundaries;
        const hasBoundary = b.north || b.south || b.east || b.west;
        // MahaRERA page dates (when captured) win over the AskRera snapshot.
        const c = { original: d.originalCompletion ?? completion[d.reraId]?.original ?? null, revised: d.revisedCompletion ?? completion[d.reraId]?.revised ?? null };
        const fromPage = !!(d.originalCompletion && d.revisedCompletion);
        return (
          <div key={d.reraId}>
            <ReraHeading reraId={d.reraId} show={many} />
            <dl className="mt-1 grid gap-x-8 sm:grid-cols-2">
              <Row label="Planning authority">{d.planningAuthority ?? <Unavailable />}</Row>
              <Row label="Land area">{area(d.landAreaSqm)}</Row>
              {d.approvedLayoutAreaSqm != null && <Row label="Approved layout area">{area(d.approvedLayoutAreaSqm)}</Row>}
              {d.permissibleBuiltupSqm != null && <Row label="Permissible built-up area">{area(d.permissibleBuiltupSqm)}</Row>}
              <Row label="Sanctioned built-up area">{area(d.sanctionedBuiltupSqm)}</Row>
              {d.rgOpenSpaceSqm != null && <Row label="Recreational open space">{area(d.rgOpenSpaceSqm)}</Row>}
              <Row label="CTS / survey number">{d.ctsSurveyNo ?? <Unavailable />}</Row>
              <Row label="Village">{d.village ?? <Unavailable />}</Row>
              {d.addressLine && <Row label="Site address (as filed)">{d.addressLine}</Row>}
              <Row label="Boundaries">
                {hasBoundary ? (
                  <ul className="space-y-0.5 font-normal">
                    {(["north", "south", "east", "west"] as const).map((k) => (
                      <li key={k}><span className="text-ink-2">{k[0].toUpperCase() + k.slice(1)}:</span> {b[k] ?? <Unavailable />}</li>
                    ))}
                  </ul>
                ) : (
                  <Unavailable />
                )}
              </Row>
              <Row label="Litigation declared by the promoter">{litigationDeclaredLabel(d.litigationDeclared)}</Row>
              <Row label="Financial encumbrance" hint={d.hasFinancialEncumbrance ? "A secured loan on the project is common; see the encumbrance document under Documents." : undefined}>
                {encumbranceLabel(d.hasFinancialEncumbrance)}
              </Row>
              <Row
                label="Completion extensions"
                hint={c.original && c.revised && c.revised > c.original ? `Original ${c.original}, now ${c.revised} (${fromPage ? "MahaRERA page" : "registry"}).` : undefined}
              >
                {d.extensionCount == null ? <Unavailable /> : d.extensionCount === 0 ? "None" : `${d.extensionCount} extension${d.extensionCount === 1 ? "" : "s"}`}
              </Row>
              <Row label="Last MahaRERA update">{d.lastReraUpdate ?? <Unavailable />}</Row>
              {d.latitude != null && d.longitude != null && (
                <Row label="Coordinates (as filed with MahaRERA)" hint="Shown as filed; the map pin appears only after the location is reviewed.">
                  <span className="tabular-nums">{d.latitude.toFixed(5)}, {d.longitude.toFixed(5)}</span>
                </Row>
              )}
            </dl>
          </div>
        );
      })}
    </ProfileSection>
  );
}
