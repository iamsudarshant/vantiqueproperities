import type { ProfileDocument, ProfileParking, ProfileQpr, Provenance } from "@/lib/profile";
import { DOC_CATEGORY_LABEL, quarterLabel } from "@/lib/quality/labels";
import { formatInr } from "@/lib/format";
import { fmtInt, linkInText, ProfileSection, ProvenanceLine, tdCls, thCls, Unavailable, ScrollArea, type HeadingLevel } from "./shared";

export function ParkingSection({ parking, provenance, headingLevel }: { parking: ProfileParking[]; provenance: Provenance | null | undefined; headingLevel?: HeadingLevel }) {
  if (!parking.length) return null;
  const many = new Set(parking.map((p) => p.reraId)).size > 1;
  const showBuilding = new Set(parking.map((p) => p.buildingName ?? "")).size > 1 || parking.some((p) => p.buildingName);
  return (
    <ProfileSection level={headingLevel} id="parking" title="Parking" provenance={<ProvenanceLine p={provenance} fallback="MahaRERA parking details (capture date not recorded)" />}>
      <ScrollArea label="Parking by type">
        <table className="w-full min-w-[560px] text-sm">
          <caption className="sr-only">Parking by type: two-wheeler, four-wheeler, total and allotted</caption>
          <thead>
            <tr className="border-b border-line">
              <th scope="col" className={thCls}>Parking type</th>
              {many && <th scope="col" className={thCls}>RERA ID</th>}
              {showBuilding && <th scope="col" className={thCls}>Building</th>}
              <th scope="col" className={thCls}>Two-wheeler</th>
              <th scope="col" className={thCls}>Four-wheeler</th>
              <th scope="col" className={thCls}>Total</th>
              <th scope="col" className={thCls}>Allotted</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {parking.map((p, i) => (
              <tr key={i}>
                <th scope="row" className={`${tdCls} text-left font-medium text-ink`}>{p.parkingType}</th>
                {many && <td className={`${tdCls} font-mono text-xs`}>{p.reraId}</td>}
                {showBuilding && <td className={tdCls}>{p.buildingName ?? <Unavailable />}</td>}
                <td className={`${tdCls} tabular-nums`}>{fmtInt(p.twoWheeler)}</td>
                <td className={`${tdCls} tabular-nums`}>{fmtInt(p.fourWheeler)}</td>
                <td className={`${tdCls} tabular-nums`}>{fmtInt(p.total)}</td>
                <td className={`${tdCls} tabular-nums`}>{fmtInt(p.allotted)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollArea>
    </ProfileSection>
  );
}

export function QprSection({ qpr, provenance, headingLevel }: { qpr: ProfileQpr[]; provenance: Provenance | null | undefined; headingLevel?: HeadingLevel }) {
  if (!qpr.length) return null;
  const many = new Set(qpr.map((q) => q.reraId)).size > 1;
  // Latest quarter per RERA ID (rows arrive newest first).
  const latest = new Set<string>();
  const seen = new Set<string>();
  for (const q of qpr) if (!seen.has(q.reraId)) { seen.add(q.reraId); latest.add(`${q.reraId}|${q.quarter}`); }
  return (
    <ProfileSection level={headingLevel} id="qpr" title="Construction progress (QPR)" provenance={<ProvenanceLine p={provenance} fallback="Quarterly progress reports filed with MahaRERA (capture date not recorded)" note="Percentages are as reported by the promoter's professionals." />}>
      <ScrollArea label="Quarterly progress reports, newest first; the latest quarter is marked">
        <table className="w-full min-w-[600px] text-sm">
          <caption className="sr-only">Quarterly progress reports, newest first; the latest quarter is marked</caption>
          <thead>
            <tr className="border-b border-line">
              <th scope="col" className={thCls}>Quarter</th>
              {many && <th scope="col" className={thCls}>RERA ID</th>}
              <th scope="col" className={thCls}>Construction</th>
              <th scope="col" className={thCls}>Units booked</th>
              <th scope="col" className={thCls}>Funds utilised</th>
              <th scope="col" className={thCls}>Source document</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {qpr.map((q) => {
              const isLatest = latest.has(`${q.reraId}|${q.quarter}`);
              return (
                <tr key={`${q.reraId}-${q.quarter}`} className={isLatest ? "bg-accent-soft" : undefined}>
                  <th scope="row" className={`${tdCls} pl-2 text-left font-medium text-ink`}>
                    {quarterLabel(q.quarter)}
                    {isLatest && <span className="ml-2 rounded-full bg-surface px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-accent-strong ring-1 ring-inset ring-accent/30">Latest</span>}
                  </th>
                  {many && <td className={`${tdCls} font-mono text-xs`}>{q.reraId}</td>}
                  <td className={`${tdCls} tabular-nums`}>{q.constructionPct != null ? `${q.constructionPct.toLocaleString("en-IN", { maximumFractionDigits: 1 })}%` : <Unavailable />}</td>
                  <td className={`${tdCls} tabular-nums`}>{fmtInt(q.unitsBooked)}</td>
                  <td className={`${tdCls} tabular-nums`}>{q.fundsUtilised != null ? formatInr(q.fundsUtilised) : <Unavailable />}</td>
                  <td className={`${tdCls} text-xs`}>
                    {q.sourceDoc ? (
                      q.sourceDoc.url && /^https?:/.test(q.sourceDoc.url) ? (
                        <a href={q.sourceDoc.url} target="_blank" rel="noopener nofollow" className={linkInText}>{q.sourceDoc.name}</a>
                      ) : (
                        q.sourceDoc.name
                      )
                    ) : (
                      <Unavailable>Not linked</Unavailable>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </ScrollArea>
    </ProfileSection>
  );
}

/** Documents: metadata and the official link only. Extracted text is never shown; a stored copy is mentioned to staff only. */
export function DocumentsSection({ documents, provenance, isStaff, headingLevel }: { documents: ProfileDocument[]; provenance: Provenance | null | undefined; isStaff: boolean; headingLevel?: HeadingLevel }) {
  if (!documents.length) return null;
  const many = new Set(documents.map((d) => d.reraId)).size > 1;
  return (
    <ProfileSection level={headingLevel} id="documents" title="Documents" provenance={<ProvenanceLine p={provenance} fallback="MahaRERA document index (capture date not recorded)" note="Open documents on the official MahaRERA portal." />}>
      <ScrollArea label="Documents filed with MahaRERA">
        <table className="w-full min-w-[600px] text-sm">
          <caption className="sr-only">Documents filed with MahaRERA: category, name, upload date and official link</caption>
          <thead>
            <tr className="border-b border-line">
              <th scope="col" className={thCls}>Category</th>
              <th scope="col" className={thCls}>Document</th>
              {many && <th scope="col" className={thCls}>RERA ID</th>}
              <th scope="col" className={thCls}>Uploaded on</th>
              <th scope="col" className={thCls}>Source</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {documents.map((d) => (
              <tr key={d.id}>
                <td className={tdCls}>{DOC_CATEGORY_LABEL[d.category] ?? d.category}</td>
                <th scope="row" className={`${tdCls} text-left font-medium text-ink`}>{d.name}</th>
                {many && <td className={`${tdCls} font-mono text-xs`}>{d.reraId}</td>}
                <td className={`${tdCls} tabular-nums`}>{d.uploadedOn ?? <Unavailable>Not recorded</Unavailable>}</td>
                <td className={`${tdCls} text-xs`}>
                  {d.sourceUrl && /^https?:/.test(d.sourceUrl) ? (
                    <a href={d.sourceUrl} target="_blank" rel="noopener nofollow" className={linkInText}>Official source<span className="sr-only">: {d.name}</span></a>
                  ) : (
                    <Unavailable>No public link</Unavailable>
                  )}
                  {isStaff && d.hasStoredCopy && <span className="ml-2 text-ink-2">· Stored copy (staff)</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollArea>
    </ProfileSection>
  );
}
