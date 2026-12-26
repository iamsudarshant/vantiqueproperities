import type { ProfileBuilding, ProfileUnitType, Provenance } from "@/lib/profile";
import { sqmToSqft } from "@/lib/quality/labels";
import { fmtInt, ProfileSection, ProvenanceLine, ReraHeading, tdCls, thCls, Unavailable, ScrollArea, type HeadingLevel } from "./shared";

/**
 * Booked vs available as a small bar. The bar is decorative (aria-hidden); the same numbers are always
 * printed as text next to it, so colour is never the only signal.
 */
export function InventoryBar({ booked, total }: { booked: number | null; total: number | null }) {
  if (booked == null || total == null || total <= 0) return <Unavailable>Not reported</Unavailable>;
  const share = Math.max(0, Math.min(1, booked / total));
  const p = Math.round(share * 100);
  return (
    <span className="flex min-w-[8rem] items-center gap-2">
      <span aria-hidden className="relative h-2 w-20 shrink-0 overflow-hidden rounded-full border border-line-strong bg-surface-3">
        <span className="absolute inset-y-0 left-0 bg-navy" style={{ width: `${p}%` }} />
      </span>
      <span className="text-xs tabular-nums text-ink-2">{p}% booked</span>
    </span>
  );
}

const sum = (xs: Array<number | null>) => (xs.length && xs.every((x) => x != null) ? (xs as number[]).reduce((a, b) => a + b, 0) : null);

export function BuildingsUnits({ buildings, unitTypes, provenance, headingLevel }: { buildings: ProfileBuilding[]; unitTypes: ProfileUnitType[]; provenance: Provenance | null | undefined; headingLevel?: HeadingLevel }) {
  if (!buildings.length && !unitTypes.length) return null;
  const reraIds = [...new Set([...buildings.map((b) => b.reraId), ...unitTypes.map((u) => u.reraId)])];
  const many = reraIds.length > 1;
  return (
    <ProfileSection level={headingLevel} id="buildings" title="Buildings & units" provenance={<ProvenanceLine p={provenance} fallback="MahaRERA building and apartment summary (capture date not recorded)" note="Booked counts are as declared by the promoter to MahaRERA." />}>
      {reraIds.map((rid) => {
        const bs = buildings.filter((b) => b.reraId === rid);
        const us = unitTypes.filter((u) => u.reraId === rid);
        const showBuildingCol = new Set(us.map((u) => u.buildingName ?? "")).size > 1;
        const tTotal = sum(us.map((u) => u.totalUnits));
        const tBooked = sum(us.map((u) => u.bookedUnits));
        return (
          <div key={rid}>
            <ReraHeading reraId={rid} show={many} />
            {bs.length > 0 && (
              <ScrollArea label="Buildings">
                <table className="w-full min-w-[640px] text-sm">
                  <caption className="sr-only">Buildings{many ? ` for ${rid}` : ""}: floors, units, CC and OC status</caption>
                  <thead>
                    <tr className="border-b border-line">
                      <th scope="col" className={thCls}>Building</th>
                      <th scope="col" className={thCls}>Floors (sanctioned / habitable)</th>
                      <th scope="col" className={thCls}>Residential</th>
                      <th scope="col" className={thCls}>Non-residential</th>
                      <th scope="col" className={thCls}>Total units</th>
                      <th scope="col" className={thCls}>CC issued up to</th>
                      <th scope="col" className={thCls}>OC status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {bs.map((b, i) => (
                      <tr key={i}>
                        <th scope="row" className={`${tdCls} text-left font-medium text-ink`}>{b.buildingName}{b.wing ? `, wing ${b.wing}` : ""}</th>
                        <td className={`${tdCls} tabular-nums`}>{b.sanctionedFloors ?? "–"} / {b.habitableFloors ?? "–"}</td>
                        <td className={`${tdCls} tabular-nums`}>{fmtInt(b.residentialUnits)}</td>
                        <td className={`${tdCls} tabular-nums`}>{fmtInt(b.nonResidentialUnits)}</td>
                        <td className={`${tdCls} tabular-nums`}>{fmtInt(b.totalUnits ?? (b.residentialUnits != null || b.nonResidentialUnits != null ? (b.residentialUnits ?? 0) + (b.nonResidentialUnits ?? 0) : null))}</td>
                        <td className={tdCls}>{b.ccIssuedUpto ?? <Unavailable />}</td>
                        <td className={tdCls}>{b.ocStatus ?? <Unavailable />}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollArea>
            )}
            {us.length > 0 && (
              <ScrollArea label="Unit types" className="mt-4">
                <table className="w-full min-w-[720px] text-sm">
                  <caption className="pb-1 text-left text-xs font-medium text-ink-2">Unit types: carpet area, total, booked and available units{many ? ` (${rid})` : ""}</caption>
                  <thead>
                    <tr className="border-b border-line">
                      <th scope="col" className={thCls}>Type</th>
                      {showBuildingCol && <th scope="col" className={thCls}>Building</th>}
                      <th scope="col" className={thCls}>Carpet (sq m)</th>
                      <th scope="col" className={thCls}>Carpet (sq ft)</th>
                      <th scope="col" className={thCls}>Total</th>
                      <th scope="col" className={thCls}>Booked</th>
                      <th scope="col" className={thCls}>Available</th>
                      <th scope="col" className={thCls}>Inventory</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {us.map((u, i) => {
                      const avail = u.availableUnits ?? (u.totalUnits != null && u.bookedUnits != null ? u.totalUnits - u.bookedUnits : null);
                      return (
                        <tr key={i}>
                          <th scope="row" className={`${tdCls} text-left font-medium text-ink`}>{u.apartmentType}</th>
                          {showBuildingCol && <td className={tdCls}>{u.buildingName ?? <Unavailable />}</td>}
                          <td className={`${tdCls} tabular-nums`}>{u.carpetAreaSqm != null ? u.carpetAreaSqm.toLocaleString("en-IN", { maximumFractionDigits: 2 }) : <Unavailable />}</td>
                          <td className={`${tdCls} tabular-nums`}>{u.carpetAreaSqft != null ? Math.round(u.carpetAreaSqft).toLocaleString("en-IN") : sqmToSqft(u.carpetAreaSqm)?.toLocaleString("en-IN") ?? <Unavailable />}</td>
                          <td className={`${tdCls} tabular-nums`}>{fmtInt(u.totalUnits)}</td>
                          <td className={`${tdCls} tabular-nums`}>{fmtInt(u.bookedUnits)}</td>
                          <td className={`${tdCls} tabular-nums`}>{fmtInt(avail)}</td>
                          <td className={tdCls}><InventoryBar booked={u.bookedUnits} total={u.totalUnits} /></td>
                        </tr>
                      );
                    })}
                  </tbody>
                  {us.length > 1 && tTotal != null && (
                    <tfoot>
                      <tr className="border-t border-line-strong">
                        <th scope="row" className={`${tdCls} text-left font-semibold text-ink`}>All types</th>
                        {showBuildingCol && <td className={tdCls} />}
                        <td className={tdCls} />
                        <td className={tdCls} />
                        <td className={`${tdCls} font-semibold tabular-nums`}>{tTotal.toLocaleString("en-IN")}</td>
                        <td className={`${tdCls} font-semibold tabular-nums`}>{fmtInt(tBooked)}</td>
                        <td className={`${tdCls} font-semibold tabular-nums`}>{tBooked != null ? (tTotal - tBooked).toLocaleString("en-IN") : "–"}</td>
                        <td className={tdCls}><InventoryBar booked={tBooked} total={tTotal} /></td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </ScrollArea>
            )}
          </div>
        );
      })}
    </ProfileSection>
  );
}

