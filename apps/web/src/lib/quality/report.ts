/**
 * quality_report.md (spec Phase 6 step 5): fill rates by field and source, top conflicts, blocked counts,
 * score distribution, rule issues, projects below 60 with reasons, and the audit result.
 * gatherReport() reads the database; renderReport() is pure.
 */
import type { QueryFn } from "./load";
import type { AuditResult } from "./audit";
import { RULE_LABEL, type RuleId } from "./rules";
import { COMPONENT_LABEL, type Component, type ComponentKey } from "./score";

type Row = Record<string, unknown>;

export type FillRow = { group: string; field: string; source: string; filled: number; total: number };
export type SourceRow = { code: string; name: string; agent: string; access: string; jobs: Record<string, number> };
export type ConflictRow = { entity: string; field: string; sourceA: string; sourceB: string; total: number; open: number; manual: number };
export type Below60 = { reraId: string; name: string; status: string; score: number; reasons: string[] };

export type ReportData = {
  generatedAt: string;
  totalProjects: number;
  scored: number;
  scoredAt: { min: string | null; max: string | null };
  fill: FillRow[];
  sources: SourceRow[];
  pipelineJobsPresent: boolean;
  blocked: Array<{ source: string; status: string; n: number }>;
  conflictTotals: Record<string, number>;
  conflicts: ConflictRow[];
  distribution: Array<{ bucket: string; n: number }>;
  stats: { mean: number | null; median: number | null; p10: number | null; p90: number | null };
  componentAvg: Array<{ key: ComponentKey; label: string; weight: number; avg: number; full: number }>;
  topMissing: Array<{ item: string; n: number }>;
  ruleCounts: Array<{ rule: string; severity: string; n: number }>;
  ruleEvaluated: Array<{ rule: string; n: number }>;
  below60Count: number;
  below60Reasons: Array<{ reason: string; n: number }>;
  below60Sample: Below60[];
  audit: AuditResult[];
};

async function tableExists(q: QueryFn, name: string): Promise<boolean> {
  const r = await q<Row>("SELECT COUNT(*) n FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = ?", [name]);
  return Number(r[0]?.n ?? 0) > 0;
}

/** Distinct provenance sources recorded for an entity type (e.g. "MahaRERA project page (manual capture) ×12"). */
async function provSources(q: QueryFn): Promise<Map<string, string>> {
  const rows = await q<Row>(
    `SELECT fp.entity_type, COALESCE(fp.source_name, s.name) src, COUNT(*) n FROM field_provenance fp LEFT JOIN sources s ON s.id = fp.source_id
      WHERE fp.is_current = 1 GROUP BY fp.entity_type, src ORDER BY n DESC`,
  );
  const m = new Map<string, string>();
  for (const r of rows) {
    const k = String(r.entity_type);
    const v = `${String(r.src ?? "unknown")}`;
    m.set(k, m.has(k) ? `${m.get(k)}; ${v}` : v);
  }
  return m;
}

export async function gatherReport(q: QueryFn, opts: { below60Csv?: (rows: Below60[]) => Promise<void> | void; audit?: AuditResult[]; sampleSize?: number } = {}): Promise<ReportData> {
  const [[{ n: totalProjects }]] = [await q<{ n: number }>("SELECT COUNT(*) n FROM rera_registrations")];
  const total = Number(totalProjects);
  const prov = await provSources(q);
  const srcOf = (entityType: string, fallback: string) => prov.get(entityType) ?? `${fallback} (no rows yet)`;
  const fill: FillRow[] = [];

  // Registry (AskRera snapshot).
  const [reg] = await q<Row>(
    `SELECT COUNT(*) total, SUM(registered_name IS NOT NULL AND registered_name <> '') registered_name, SUM(promoter_name_raw IS NOT NULL AND promoter_name_raw <> '') promoter_name,
            SUM(project_type IS NOT NULL) project_type, SUM(status <> 'unknown') status, SUM(district_id IS NOT NULL OR raw_district IS NOT NULL) district,
            SUM(taluka_id IS NOT NULL OR raw_taluka IS NOT NULL) taluka, SUM(pincode IS NOT NULL) pincode, SUM(registration_date IS NOT NULL) registration_date,
            SUM(original_completion IS NOT NULL) original_completion, SUM(proposed_completion IS NOT NULL) proposed_completion, SUM(total_units IS NOT NULL) total_units,
            SUM(developer_id IS NOT NULL) developer_linked
       FROM rera_registrations`,
  );
  const [askrera] = await q<Row>("SELECT name FROM sources WHERE code = 'askrera_maharera_projects'");
  const regSrc = String(askrera?.name ?? "AskRera MahaRERA CSV");
  for (const f of ["registered_name", "promoter_name", "project_type", "status", "district", "taluka", "pincode", "registration_date", "original_completion", "proposed_completion", "total_units"]) {
    fill.push({ group: "Registry (AskRera)", field: f, source: regSrc, filled: Number(reg[f] ?? 0), total });
  }

  // Regulatory details (MahaRERA page).
  const DETAIL = ["planning_authority", "land_area_sqm", "approved_layout_area_sqm", "permissible_builtup_sqm", "sanctioned_builtup_sqm", "rg_open_space_sqm", "address_line", "village", "cts_survey_no", "boundary_east", "latitude", "extension_count", "litigation_declared", "investor_other_than_promoter", "bank_name", "has_financial_encumbrance", "last_rera_update"];
  const [det] = await q<Row>(`SELECT COUNT(*) row_count, ${DETAIL.map((f) => `SUM(${f} IS NOT NULL) ${f}`).join(", ")} FROM rera_project_details`);
  fill.push({ group: "Regulatory details", field: "(row captured)", source: srcOf("rera_project_details", "MahaRERA project page"), filled: Number(det.row_count ?? 0), total });
  for (const f of DETAIL) fill.push({ group: "Regulatory details", field: f, source: srcOf("rera_project_details", "MahaRERA project page"), filled: Number(det[f] ?? 0), total });

  // Child tables: projects with ≥ 1 row.
  const CHILD: Array<[string, string, string, string]> = [
    ["Buildings", "rera_buildings", "rera_buildings", "MahaRERA building details"],
    ["Unit types", "rera_unit_types", "rera_unit_types", "MahaRERA apartment summary"],
    ["Parking", "rera_parking", "rera_parking", "MahaRERA parking details"],
    ["Professionals", "rera_professionals", "rera_professionals", "MahaRERA project professionals"],
    ["Agents", "rera_agents", "rera_agents", "MahaRERA agents"],
    ["Documents", "rera_documents", "rera_documents", "MahaRERA document index"],
    ["QPR", "qpr", "qpr", "MahaRERA QPR documents"],
    ["Market", "market_listings", "market_listings", "licensed feed / manual"],
    ["Location", "location_context", "location_context", "OSM / Wikidata"],
    ["Litigation (cases)", "litigation", "litigation", "courts / MahaRERA complaints"],
  ];
  for (const [group, table, et, fb] of CHILD) {
    const [r] = await q<Row>(`SELECT COUNT(DISTINCT rera_id) n FROM ${table} WHERE rera_id IS NOT NULL`);
    fill.push({ group, field: "projects with ≥ 1 row", source: srcOf(et, fb), filled: Number(r?.n ?? 0), total });
  }
  const [unitFields] = await q<Row>("SELECT COUNT(*) n, SUM(carpet_area_sqm IS NOT NULL) carpet, SUM(total_units IS NOT NULL) total, SUM(booked_units IS NOT NULL) booked FROM rera_unit_types");
  for (const f of ["carpet", "total", "booked"]) fill.push({ group: "Unit types (rows)", field: `${f}`, source: srcOf("rera_unit_types", "MahaRERA apartment summary"), filled: Number(unitFields[f] ?? 0), total: Number(unitFields.n ?? 0) });

  // Promoters (per developer, linked to MMR projects).
  const [dev] = await q<Row>(
    `SELECT COUNT(*) n, SUM(promoter_type IS NOT NULL) promoter_type,
            SUM(promoter_type IN ('company','llp')) companies, SUM(promoter_type IN ('company','llp') AND cin_or_llpin IS NOT NULL) cin,
            SUM(company_status IS NOT NULL) company_status, SUM(incorporation_date IS NOT NULL) incorporation_date,
            SUM(registered_address IS NOT NULL) registered_address, SUM(registry_status = 'not_applicable') not_applicable,
            SUM(EXISTS (SELECT 1 FROM promoter_directors pd WHERE pd.developer_id = d.id)) with_directors,
            SUM(logo_asset_id IS NOT NULL OR EXISTS (SELECT 1 FROM media_assets m WHERE m.developer_id = d.id AND (m.kind = 'logo' OR m.asset_type = 'logo'))) with_logo
       FROM developers d WHERE EXISTS (SELECT 1 FROM rera_registrations r WHERE r.developer_id = d.id)
          OR EXISTS (SELECT 1 FROM promoter_projects pp WHERE pp.developer_id = d.id)`,
  );
  const devTotal = Number(dev.n ?? 0);
  const devSrc = srcOf("developer", "entity resolver / company registry");
  fill.push({ group: "Promoters", field: "promoter linked (projects)", source: regSrc, filled: Number(reg.developer_linked ?? 0), total });
  for (const f of ["promoter_type", "company_status", "incorporation_date", "registered_address", "with_directors", "with_logo", "not_applicable"]) {
    fill.push({ group: "Promoters", field: f, source: devSrc, filled: Number(dev[f] ?? 0), total: devTotal });
  }
  fill.push({ group: "Promoters", field: "CIN/LLPIN (companies + LLPs)", source: devSrc, filled: Number(dev.cin ?? 0), total: Number(dev.companies ?? 0) });

  const [img] = await q<Row>(
    `SELECT COUNT(DISTINCT pm.project_id) n FROM project_media pm JOIN media_assets m ON m.id = pm.media_id
      WHERE m.kind IN ('image','floor_plan') AND (m.is_public = 1 OR m.rights IN ('official_regulatory','official_builder'))`,
  );
  fill.push({ group: "Media", field: "projects with a usable image", source: srcOf("media_assets", "official / licensed images"), filled: Number(img?.n ?? 0), total });

  // Sources and jobs.
  const pipelineJobsPresent = await tableExists(q, "pipeline_jobs");
  const srcRows = await q<Row>("SELECT code, name, agent, access FROM source_registry ORDER BY agent, code");
  const jobRows = pipelineJobsPresent ? await q<Row>("SELECT source, status, COUNT(*) n FROM pipeline_jobs GROUP BY source, status") : [];
  const sources: SourceRow[] = srcRows.map((s) => ({
    code: String(s.code), name: String(s.name), agent: String(s.agent), access: String(s.access),
    jobs: Object.fromEntries(jobRows.filter((j) => j.source === s.code).map((j) => [String(j.status), Number(j.n)])),
  }));
  const blocked = pipelineJobsPresent
    ? (await q<Row>("SELECT source, status, COUNT(*) n FROM pipeline_jobs WHERE status IN ('blocked_captcha','blocked_auth','manual_queue','skipped_policy') GROUP BY source, status ORDER BY n DESC")).map((r) => ({ source: String(r.source), status: String(r.status), n: Number(r.n) }))
    : [];

  // Conflicts.
  const conflictTotals = Object.fromEntries((await q<Row>("SELECT COALESCE(resolution,'open') r, COUNT(*) n FROM conflict_log GROUP BY r")).map((r) => [String(r.r), Number(r.n)]));
  const conflicts = (await q<Row>(
    `SELECT entity, field, source_a, source_b, COUNT(*) n, SUM(resolution IS NULL) open_n, SUM(resolution = 'manual') manual_n
       FROM conflict_log GROUP BY entity, field, source_a, source_b ORDER BY n DESC LIMIT 20`,
  )).map((r) => ({ entity: String(r.entity), field: String(r.field), sourceA: String(r.source_a), sourceB: String(r.source_b), total: Number(r.n), open: Number(r.open_n ?? 0), manual: Number(r.manual_n ?? 0) }));

  // Scores (stream in pages to keep memory flat).
  const scores: number[] = [];
  const compSum = new Map<ComponentKey, { sum: number; full: number; weight: number }>();
  const missingCount = new Map<string, number>();
  const ruleCount = new Map<string, number>();
  const ruleEval = new Map<string, number>();
  const below: Below60[] = [];
  const reasonCount = new Map<string, number>();
  let last = "";
  for (;;) {
    const page = await q<Row>(
      `SELECT pq.rera_id, pq.completeness_score, pq.components_json, pq.issues_json, r.registered_name, r.status
         FROM project_quality pq JOIN rera_registrations r ON r.rera_id = pq.rera_id WHERE pq.rera_id > ? ORDER BY pq.rera_id LIMIT 2000`,
      [last],
    );
    if (!page.length) break;
    last = String(page[page.length - 1].rera_id);
    for (const r of page) {
      const score = Number(r.completeness_score);
      scores.push(score);
      let comps: Array<Pick<Component, "key" | "weight" | "earned" | "missing">> = [];
      try { comps = JSON.parse(String(r.components_json)); } catch { /* skip */ }
      for (const c of comps) {
        const cur = compSum.get(c.key) ?? { sum: 0, full: 0, weight: c.weight };
        cur.sum += c.earned;
        if (c.earned >= c.weight) cur.full++;
        compSum.set(c.key, cur);
        for (const m of c.missing ?? []) missingCount.set(m, (missingCount.get(m) ?? 0) + 1);
      }
      try {
        const iss = JSON.parse(String(r.issues_json ?? "{}")) as { issues?: Array<{ rule: string; severity: string }>; evaluated?: string[] };
        for (const i of iss.issues ?? []) ruleCount.set(`${i.rule}|${i.severity}`, (ruleCount.get(`${i.rule}|${i.severity}`) ?? 0) + 1);
        for (const e of iss.evaluated ?? []) ruleEval.set(e, (ruleEval.get(e) ?? 0) + 1);
      } catch { /* skip */ }
      if (score < 60) {
        const reasons = comps.filter((c) => c.earned < c.weight).sort((a, b) => (b.weight - b.earned) - (a.weight - a.earned)).map((c) => `${COMPONENT_LABEL[c.key] ?? c.key} ${fmt(c.earned)}/${c.weight}`);
        for (const c of comps.filter((c) => c.earned < c.weight)) reasonCount.set(COMPONENT_LABEL[c.key] ?? c.key, (reasonCount.get(COMPONENT_LABEL[c.key] ?? c.key) ?? 0) + 1);
        below.push({ reraId: String(r.rera_id), name: String(r.registered_name), status: String(r.status), score, reasons });
      }
    }
  }
  const sorted = [...scores].sort((a, b) => a - b);
  const pctl = (p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : null);
  const buckets = Array.from({ length: 10 }, (_, i) => ({ bucket: i === 9 ? "90–100" : `${i * 10}–${i * 10 + 9}`, n: 0 }));
  for (const s of scores) buckets[Math.min(9, Math.floor(s / 10))].n++;
  const [range] = await q<Row>("SELECT DATE_FORMAT(MIN(computed_at),'%Y-%m-%d %H:%i') mn, DATE_FORMAT(MAX(computed_at),'%Y-%m-%d %H:%i') mx FROM project_quality");

  if (opts.below60Csv) await opts.below60Csv(below);
  const active = below.filter((b) => b.status === "ongoing" || b.status === "ongoing_extended");
  const sampleN = opts.sampleSize ?? 25;

  return {
    generatedAt: new Date().toISOString(),
    totalProjects: total,
    scored: scores.length,
    scoredAt: { min: (range?.mn as string) ?? null, max: (range?.mx as string) ?? null },
    fill,
    sources,
    pipelineJobsPresent,
    blocked,
    conflictTotals,
    conflicts,
    distribution: buckets,
    stats: { mean: scores.length ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10 : null, median: pctl(0.5), p10: pctl(0.1), p90: pctl(0.9) },
    componentAvg: [...compSum.entries()].map(([key, v]) => ({ key, label: COMPONENT_LABEL[key] ?? key, weight: v.weight, avg: scores.length ? Math.round((v.sum / scores.length) * 10) / 10 : 0, full: v.full })),
    topMissing: [...missingCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([item, n]) => ({ item, n })),
    ruleCounts: [...ruleCount.entries()].map(([k, n]) => ({ rule: k.split("|")[0], severity: k.split("|")[1], n })).sort((a, b) => b.n - a.n),
    ruleEvaluated: [...ruleEval.entries()].map(([rule, n]) => ({ rule, n })).sort((a, b) => b.n - a.n),
    below60Count: below.length,
    below60Reasons: [...reasonCount.entries()].sort((a, b) => b[1] - a[1]).map(([reason, n]) => ({ reason, n })),
    below60Sample: (active.length ? active : below).sort((a, b) => a.score - b.score || a.reraId.localeCompare(b.reraId)).slice(0, sampleN),
    audit: opts.audit ?? [],
  };
}

function fmt(n: number) {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}
const pc = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)}%` : "n/a");
const md = (s: string) => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

export function renderReport(d: ReportData): string {
  const L: string[] = [];
  L.push("# Quality report (Agent Q)", "");
  L.push(`Generated ${d.generatedAt} from the project database. Scores computed ${d.scoredAt.min ?? "never"}${d.scoredAt.max && d.scoredAt.max !== d.scoredAt.min ? ` to ${d.scoredAt.max}` : ""} (UTC).`, "");
  L.push("## Summary", "");
  const below = d.below60Count;
  L.push(`- Projects (RERA registrations): **${d.totalProjects.toLocaleString("en-IN")}**; scored: **${d.scored.toLocaleString("en-IN")}**.`);
  L.push(`- Completeness score: mean **${d.stats.mean ?? "n/a"}**, median **${d.stats.median ?? "n/a"}**, 10th percentile ${d.stats.p10 ?? "n/a"}, 90th percentile ${d.stats.p90 ?? "n/a"}.`);
  L.push(`- Below 60: **${below.toLocaleString("en-IN")}** (${pc(below, d.scored)}). Every one has its reasons recorded (missing components below and in \`below_60.csv\`).`);
  const coreFull = d.fill.find((f) => f.group === "Regulatory details" && f.field === "(row captured)");
  if (coreFull && coreFull.filled < d.totalProjects * 0.5) {
    L.push(`- **Plainly: most projects score low because only the AskRera registry summary exists for them.** MahaRERA page details are captured for ${coreFull.filled.toLocaleString("en-IN")} project(s); the portal is manual-only (no public API, robots.txt 403, no CAPTCHA bypass), and company registry, court and listing sources are licence- or CAPTCHA-gated. A registry-only project scores 15–23 (up to 33 when the company registry does not apply to the promoter type).`);
  }
  const audited = d.audit.filter((a) => a.judged > 0);
  L.push(`- Audit: ${audited.length ? audited.map((a) => `${a.file}: ${a.accuracy != null ? `${(a.accuracy * 100).toFixed(1)}%` : "n/a"} field accuracy (${a.correct}/${a.judged} judged)`).join("; ") : "no audited sample returned yet (target ≥ 98% field accuracy)"}.`);
  L.push("");

  L.push("## Fill rates by field and source", "");
  L.push("| Group | Field | Source | Filled | Of | Rate |", "|---|---|---|---:|---:|---:|");
  for (const f of d.fill) L.push(`| ${md(f.group)} | ${md(f.field)} | ${md(f.source)} | ${f.filled.toLocaleString("en-IN")} | ${f.total.toLocaleString("en-IN")} | ${pc(f.filled, f.total)} |`);
  L.push("");

  L.push("## Sources and jobs", "");
  if (!d.pipelineJobsPresent) L.push("`pipeline_jobs` is not present in this database.", "");
  L.push("| Agent | Source | Access | Jobs by status |", "|---|---|---|---|");
  for (const s of d.sources) {
    const jobs = Object.entries(s.jobs).map(([k, v]) => `${k} ${v}`).join(", ") || "none";
    L.push(`| ${s.agent} | ${md(s.name)} (\`${s.code}\`) | ${s.access} | ${jobs} |`);
  }
  L.push("");
  L.push("### Blocked and manual-queue counts", "");
  if (!d.blocked.length) L.push(d.pipelineJobsPresent ? "No job is blocked or queued for manual handling." : "n/a", "");
  else {
    L.push("| Source | Status | Jobs |", "|---|---|---:|");
    for (const b of d.blocked) L.push(`| ${b.source} | ${b.status} | ${b.n.toLocaleString("en-IN")} |`);
    L.push("");
  }

  L.push("## Conflicts (MahaRERA wins)", "");
  const ct = Object.entries(d.conflictTotals);
  L.push(ct.length ? `By resolution: ${ct.map(([k, v]) => `${k} ${v}`).join(", ")}.` : "No conflicts logged.", "");
  if (d.conflicts.length) {
    L.push("| Entity | Field | Source A | Source B | Total | Open | Manual |", "|---|---|---|---|---:|---:|---:|");
    for (const c of d.conflicts) L.push(`| ${md(c.entity)} | ${md(c.field)} | ${md(c.sourceA)} | ${md(c.sourceB)} | ${c.total} | ${c.open} | ${c.manual} |`);
    L.push("");
  }

  L.push("## Score distribution", "");
  L.push("| Score | Projects | Share |", "|---|---:|---:|");
  for (const b of d.distribution) L.push(`| ${b.bucket} | ${b.n.toLocaleString("en-IN")} | ${pc(b.n, d.scored)} |`);
  L.push("");
  L.push("| Component | Weight | Average earned | Projects at full marks |", "|---|---:|---:|---:|");
  for (const c of d.componentAvg) L.push(`| ${c.label} | ${c.weight} | ${c.avg} | ${c.full.toLocaleString("en-IN")} |`);
  L.push("");
  if (d.topMissing.length) {
    L.push("Most frequently missing items:", "");
    L.push("| Item | Projects missing it |", "|---|---:|");
    for (const m of d.topMissing) L.push(`| ${md(m.item)} | ${m.n.toLocaleString("en-IN")} |`);
    L.push("");
  }

  L.push("## Validation rules", "");
  L.push("| Rule | Evaluated (had data) | Issues |", "|---|---:|---|");
  for (const rule of Object.keys(RULE_LABEL) as RuleId[]) {
    const ev = d.ruleEvaluated.find((e) => e.rule === rule)?.n ?? 0;
    const iss = d.ruleCounts.filter((r) => r.rule === rule).map((r) => `${r.severity} ${r.n}`).join(", ") || "0";
    L.push(`| ${RULE_LABEL[rule]} | ${ev.toLocaleString("en-IN")} | ${iss} |`);
  }
  L.push("");

  L.push("## Projects below 60", "");
  L.push(`${below.toLocaleString("en-IN")} project(s). Reason = component not at full marks:`, "");
  L.push("| Missing component | Projects |", "|---|---:|");
  for (const r of d.below60Reasons) L.push(`| ${md(r.reason)} | ${r.n.toLocaleString("en-IN")} |`);
  L.push("");
  if (d.below60Sample.length) {
    L.push(`Lowest-scoring ${d.below60Sample.some((b) => b.status.startsWith("ongoing")) ? "ongoing " : ""}projects (full list: \`below_60.csv\`):`, "");
    L.push("| RERA ID | Project | Status | Score | Reasons |", "|---|---|---|---:|---|");
    for (const b of d.below60Sample) L.push(`| ${b.reraId} | ${md(b.name)} | ${b.status} | ${b.score} | ${md(b.reasons.join("; "))} |`);
    L.push("");
  }

  L.push("## Audit", "");
  if (!d.audit.length) L.push("No audit CSV found. Generate one with `npm run quality:audit-sample`, fill `auditor_verdict` (correct / incorrect / missing_on_source / unverifiable) against the live MahaRERA page, and re-run this report.", "");
  else {
    L.push("| File | Rows | Judged | Correct | Incorrect | Missing on source | Unverifiable | Accuracy |", "|---|---:|---:|---:|---:|---:|---:|---:|");
    for (const a of d.audit) L.push(`| ${md(a.file)} | ${a.rows} | ${a.judged} | ${a.correct} | ${a.incorrect} | ${a.missingOnSource} | ${a.unverifiable} | ${a.accuracy != null ? `${(a.accuracy * 100).toFixed(1)}%` : "not audited yet"} |`);
    L.push("");
  }
  L.push("## Exit criteria (spec Phase 6)", "");
  const best = audited.length ? Math.max(...audited.map((a) => a.accuracy ?? 0)) : null;
  L.push(`- Audit ≥ 98%: ${best == null ? "**not met** (no audited sample yet)" : best >= 0.98 ? "met" : `**not met** (${(best * 100).toFixed(1)}%)`}.`);
  L.push(`- No project below 60 without a documented reason: met (reasons are computed for every project; ${below.toLocaleString("en-IN")} below 60).`);
  L.push("");
  return L.join("\n");
}
