import { Scales } from "@/components/icons";
import type { LitigationScreening, ProfileLitigation } from "@/lib/profile";
import { FORUM_LABEL, litigationDeclaredLabel, pct } from "@/lib/quality/labels";
import { linkInText, ProfileSection, tdCls, thCls, Unavailable, ScrollArea } from "./shared";

/**
 * "Legal & disputes". Always rendered: an honest "Not yet screened" beats silence.
 * Only accepted matches, or matches with confidence ≥ 0.7 that were not rejected, reach this component (lib/profile.ts).
 */
export function LegalDisputes({ cases, screening, declared }: { cases: ProfileLitigation[]; screening: LitigationScreening; declared: boolean | null }) {
  const screenedNames = screening.sources.filter((s) => ["done", "partial", "not_found"].includes(s.status)).map((s) => s.name);
  const blocked = screening.sources.filter((s) => s.status.startsWith("blocked") || s.status === "manual_queue");
  return (
    <ProfileSection id="legal" title="Legal & disputes">
      {declared != null && (
        <p className="mt-2 text-sm text-ink">
          <span className="text-ink-2">Declared to MahaRERA: </span>
          {litigationDeclaredLabel(declared)}
        </p>
      )}
      {cases.length > 0 ? (
        <>
          <ScrollArea label="Cases matched to this project or its promoter">
            <table className="w-full min-w-[640px] text-sm">
              <caption className="sr-only">Cases matched to this project or its promoter</caption>
              <thead>
                <tr className="border-b border-line">
                  <th scope="col" className={thCls}>Forum</th>
                  <th scope="col" className={thCls}>Case number</th>
                  <th scope="col" className={thCls}>Status</th>
                  <th scope="col" className={thCls}>Filed</th>
                  <th scope="col" className={thCls}>Next date</th>
                  <th scope="col" className={thCls}>Match</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {cases.map((c) => (
                  <tr key={c.id}>
                    <td className={tdCls}>{FORUM_LABEL[c.forum] ?? c.forum}</td>
                    <th scope="row" className={`${tdCls} text-left font-medium text-ink`}>
                      {c.sourceUrl && /^https?:/.test(c.sourceUrl) ? (
                        <a href={c.sourceUrl} target="_blank" rel="noopener nofollow" className={linkInText}>{c.caseNo}</a>
                      ) : (
                        c.caseNo
                      )}
                    </th>
                    <td className={tdCls}>{c.status ?? <Unavailable>Not recorded</Unavailable>}</td>
                    <td className={`${tdCls} tabular-nums`}>{c.filingDate ?? <Unavailable>–</Unavailable>}</td>
                    <td className={`${tdCls} tabular-nums`}>{c.nextDate ?? <Unavailable>–</Unavailable>}</td>
                    <td className={`${tdCls} text-xs text-ink-2`}>
                      {c.reraId ? "By RERA number" : "By promoter"}: match confidence {pct(c.matchConfidence)}; verify with the court record.
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollArea>
          <p className="mt-2 text-xs text-ink-3">
            A listed case is not a finding of wrongdoing. Matches by promoter name may refer to another project of the same promoter.
          </p>
        </>
      ) : screening.screened ? (
        <p className="mt-2 flex items-start gap-2 text-sm text-ink">
          <Scales size={20} className="mt-0.5 shrink-0 text-ink-3" aria-hidden />
          <span>No cases found in screened sources{screening.asOf ? ` (as of ${screening.asOf})` : ""}.</span>
        </p>
      ) : (
        <p className="mt-2 flex items-start gap-2 text-sm text-ink">
          <Scales size={20} className="mt-0.5 shrink-0 text-ink-3" aria-hidden />
          <span>Not yet screened. We have not yet checked MahaRERA complaints or court records for this project.</span>
        </p>
      )}
      <p className="mt-3 text-xs text-ink-3">
        Screened sources: {screenedNames.length ? screenedNames.join(", ") : "none yet"}
        {screening.asOf ? ` · as of ${screening.asOf}` : ""}
        {blocked.length ? ` · not checked automatically (CAPTCHA or licence): ${blocked.map((b) => b.name).join(", ")}` : ""}.
      </p>
    </ProfileSection>
  );
}
