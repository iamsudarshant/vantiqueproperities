import { Scales } from "@/components/icons";
import { FORUM_LABEL, getLegalSummary, type LegalSummary, type PublicLegalRecord } from "@/lib/legal/store";
import { linkInText, ProfileSection, type HeadingLevel } from "./shared";

/**
 * "Insolvency and court records" (server component; loads its own data).
 *
 *   <LegalSection reraIds={[...]} />      project page: the project's own records + records about its promoter(s)
 *   <LegalSection developerId={id} />     developer page: every record about the promoter
 *
 * Shows ONLY accepted records: exact matches (CIN/LLPIN or exact company/LLP name), staff-approved candidates and
 * staff-entered cases. Wording is factual and neutral; nothing beyond what the listed record states. When nothing was
 * found it says so with the sources and date, and never calls a project or promoter "clean".
 */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function fmtDate(iso: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : null;
}

function joinList(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** The one-line factual statement for a record (no allegation beyond the record). */
export function recordSentence(r: PublicLegalRecord): string {
  const date = fmtDate(r.orderDate ?? r.filingDate);
  if (r.sourceCode === "ibbi_public_announcements" && r.entryKind === "automated") {
    const kind = (r.caseType ?? "").replace(/\s*public announcement$/i, "") || r.status || "insolvency process";
    return `Listed in IBBI public announcement (${kind})${date ? `, ${date}` : ""}`;
  }
  if (r.sourceCode === "ibbi_claims" && r.entryKind === "automated") {
    return `Listed on the IBBI claims list as under ${r.status ?? "an insolvency process"}${date ? ` (claims list updated ${date})` : ""}`;
  }
  if (r.sourceCode === "ibbi_nclt_orders" && r.entryKind === "automated") {
    const type = (r.caseType ?? "").replace(/^NCLT order:\s*/i, "") || "order";
    const caseNo = r.caseNo && !/^NCLT order /.test(r.caseNo) ? ` (case ${r.caseNo})` : "";
    return `NCLT order published by IBBI: ${type}${date ? `, ${date}` : ""}${caseNo}`;
  }
  const parts = [`${FORUM_LABEL[r.forum] ?? r.forum}: case ${r.caseNo}${r.caseType ? ` (${r.caseType})` : ""}`];
  if (r.status) parts.push(`status as recorded: ${r.status}`);
  if (r.filingDate) parts.push(`filed ${fmtDate(r.filingDate)}`);
  if (r.orderDate) parts.push(`order ${fmtDate(r.orderDate)}`);
  return parts.join("; ");
}

const BASIS: Record<PublicLegalRecord["basis"], string> = {
  project: "recorded against this project",
  cin: "matched by CIN/LLPIN",
  legal_name: "matched by exact company name",
  reviewed: "name match approved by our staff",
  manual: "entered by our staff from the official record",
};

function RecordItem({ r, showPromoter }: { r: PublicLegalRecord; showPromoter: boolean }) {
  const sentence = recordSentence(r);
  return (
    <li className="py-2.5">
      <p className="text-sm text-ink">
        {sentence}
        {r.sourceUrl && /^https?:\/\//.test(r.sourceUrl) ? (
          <>
            {" — "}
            <a href={r.sourceUrl} target="_blank" rel="noopener nofollow" className={linkInText}>source</a>
          </>
        ) : null}
      </p>
      {r.summary && <p className="mt-0.5 text-sm text-ink-2">{r.summary}</p>}
      <p className="mt-0.5 text-xs text-ink-3">
        {showPromoter && r.developerName && !r.reraId ? `About the promoter ${r.developerName}; ` : ""}
        {BASIS[r.basis]}
        {r.fetchedAt ? ` · retrieved ${fmtDate(r.fetchedAt)}` : ""}
      </p>
    </li>
  );
}

export function LegalSectionView({ summary, scope, headingLevel }: { summary: LegalSummary; scope: "project" | "developer"; headingLevel?: HeadingLevel }) {
  const { records, checked, notAutomated, lastChecked } = summary;
  const checkedNames = joinList(checked.map((c) => c.name));
  const asOf = fmtDate(lastChecked);
  return (
    <ProfileSection level={headingLevel} id="legal-records" title="Insolvency and court records">
      {records.length > 0 ? (
        <>
          <ul className="mt-2 divide-y divide-line">
            {records.map((r) => <RecordItem key={r.id} r={r} showPromoter={scope === "project"} />)}
          </ul>
          <p className="mt-2 text-xs text-ink-3">
            Each line repeats what the public record lists; open the source for the full record and its current status.
            {scope === "project" ? " A record about the promoter may concern another of its projects or none." : ""}
          </p>
        </>
      ) : checked.length > 0 ? (
        <p className="mt-2 flex items-start gap-2 text-sm text-ink">
          <Scales size={20} className="mt-0.5 shrink-0 text-ink-3" aria-hidden />
          <span>No records found in {checkedNames} as of {asOf}.</span>
        </p>
      ) : (
        <p className="mt-2 flex items-start gap-2 text-sm text-ink">
          <Scales size={20} className="mt-0.5 shrink-0 text-ink-3" aria-hidden />
          <span>Not yet checked against insolvency or court records.</span>
        </p>
      )}
      <p className="mt-3 text-xs text-ink-3">
        {checked.length ? `Last checked ${asOf}; sources checked: ${checkedNames}.` : "Sources checked: none yet."}
        {notAutomated.length ? ` Not checked automatically (CAPTCHA, login, licence or no public list): ${joinList(notAutomated)}; cases from these appear only when our staff record them.` : ""}
      </p>
    </ProfileSection>
  );
}

export async function LegalSection({ reraIds, developerId, headingLevel }: { reraIds?: string[]; developerId?: number; headingLevel?: HeadingLevel }) {
  const summary = await getLegalSummary({ reraIds, developerIds: developerId ? [developerId] : [] }).catch(() => null);
  if (!summary) return null;
  return <LegalSectionView summary={summary} scope={reraIds?.length ? "project" : "developer"} headingLevel={headingLevel} />;
}

export default LegalSection;
