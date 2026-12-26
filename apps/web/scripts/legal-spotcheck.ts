/**
 * Legal records, step 3: spot-check published matches by re-opening the source.
 *
 *   npm run legal:spotcheck                 10 random accepted automated matches (spread over the sources)
 *   npm run legal:spotcheck -- --n 20
 *
 * For each sample it fetches the source again (politely: robots.txt, ≥ 3 s, generic User-Agent) and confirms that the
 * record is still listed under the same corporate debtor name:
 *   announcements / NCLT orders → the site's own name search (?title=…) must list the same document;
 *   claims list                 → IBBI's page for the record's CIN (/claims/version-details/<CIN>) must name the same debtor.
 * It also prints our promoter's name and projects so a person can confirm the identity.
 */
import { arg } from "./pipeline-args";
import { pool, query } from "../src/lib/db";
import { normalisePromoterName } from "../src/lib/entities/normalise";
import { legalFetcher } from "../src/lib/legal/collect";
import { cellText, IBBI_ORIGIN, IBBI_LIST_PATH, parseIbbiPage, type IbbiSource } from "../src/lib/legal/ibbi-parse";

type Sample = {
  id: number; source_code: IbbiSource; subject_name: string; name_key: string; cin: string | null; record_date: string | null; document_url: string | null;
  case_type: string; legal_name: string; developer_id: number; match_method: string; projects: string | null;
};

async function main() {
  const n = Math.max(1, Math.min(50, Number(arg("--n") ?? 10)));
  const perSource = Math.ceil(n / 3);
  const rows: Sample[] = [];
  for (const s of ["ibbi_public_announcements", "ibbi_nclt_orders", "ibbi_claims"]) {
    rows.push(...(await query<Sample>(
      `SELECT l.id, r.source_code, r.subject_name, r.name_key, r.cin, DATE_FORMAT(r.record_date, '%Y-%m-%d') record_date, r.document_url, r.case_type,
              d.legal_name, d.id developer_id, l.match_method,
              (SELECT GROUP_CONCAT(CONCAT(x.rera_id, ' ', x.registered_name) SEPARATOR ' | ') FROM rera_registrations x WHERE x.developer_id = d.id) projects
         FROM litigation l JOIN legal_source_records r ON r.id = l.legal_record_id JOIN developers d ON d.id = l.developer_id
        WHERE l.entry_kind = 'automated' AND l.review_status = 'accepted' AND r.source_code = ?
        ORDER BY RAND() LIMIT ?`,
      [s, perSource],
    )));
  }
  const sample = rows.slice(0, n);
  const fetcher = legalFetcher();
  let confirmed = 0;
  for (const [i, s] of sample.entries()) {
    let url: string;
    let ok = false;
    let detail = "";
    if (s.source_code === "ibbi_claims") {
      url = s.document_url ?? `${IBBI_ORIGIN}${IBBI_LIST_PATH.ibbi_claims}`;
      const res = await fetcher.get(url);
      if (res.ok) {
        const text = cellText(res.text());
        const key = normalisePromoterName(text).key;
        ok = (key.includes(s.name_key) || text.toUpperCase().includes(s.subject_name.toUpperCase()));
        detail = ok ? `debtor named on IBBI's page for CIN ${s.cin ?? "?"}` : "debtor name not found on the page";
      } else detail = `fetch failed: ${res.reason}`;
    } else {
      // IBBI's search returns nothing when the term contains "&": search on the part before it.
      const term = s.subject_name.split("&")[0].trim();
      url = `${IBBI_ORIGIN}${IBBI_LIST_PATH[s.source_code]}?title=${encodeURIComponent(term)}&limit=100`;
      const res = await fetcher.get(url);
      if (res.ok) {
        const parsed = parseIbbiPage(s.source_code, res.text(), url);
        const hit = parsed.records.find((r) => r.documentUrl === s.document_url) ?? parsed.records.find((r) => r.nameKey === s.name_key && r.recordDate === s.record_date);
        ok = !!hit && hit.nameKey === s.name_key;
        detail = ok ? `listed: "${hit!.subjectName}", ${hit!.recordDate ?? "no date"}, ${hit!.caseType}` : `not in the ${parsed.records.length} search result(s)`;
      } else detail = `fetch failed: ${res.reason}`;
    }
    if (ok) confirmed++;
    const sameKey = normalisePromoterName(s.legal_name).key === s.name_key;
    console.log(`\n#${i + 1} ${ok ? "CONFIRMED" : "NOT CONFIRMED"} · ${s.source_code} · litigation #${s.id}`);
    console.log(`  record:   ${s.subject_name}${s.cin ? ` (CIN ${s.cin})` : ""} · ${s.case_type} · ${s.record_date ?? "no date"}`);
    console.log(`  promoter: #${s.developer_id} ${s.legal_name} · match ${s.match_method} · normalised names equal: ${sameKey}`);
    console.log(`  projects: ${(s.projects ?? "none").slice(0, 300)}`);
    console.log(`  checked:  ${url}`);
    console.log(`  result:   ${detail}`);
  }
  console.log(`\n${confirmed}/${sample.length} confirmed at the source.`);
  await pool().end();
}

main().catch(async (e) => {
  console.error(e);
  await pool().end().catch(() => {});
  process.exit(1);
});
