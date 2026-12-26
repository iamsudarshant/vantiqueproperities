/**
 * Due-diligence stages 2–3 rescan engines.
 *   npm run dd:ocr                                    tesseract on files without a tesseract extraction
 *   npm run dd:ocr -- --mode=failed                   reprocess failed files
 *   npm run dd:ocr -- --files=12.15.40                reprocess selected files
 *   npm run dd:ocr -- --engine=claude-vision          Claude vision (only with ANTHROPIC_API_KEY; otherwise skipped)
 *   npm run dd:ocr -- --docs                          documents only (PDF text; DOCX/XLSX are TODO)
 *   npm run dd:ocr -- --eval=1309,44420,6369          offline accuracy check: tesseract parser vs claude-session JSON
 *                                                     for those view ids (no DB writes)
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { RowDataPacket } from "../src/lib/pg-compat";
import { pool } from "../src/lib/db";
import { normalizeField } from "../src/lib/dd/normalize";
import { filesFor, ocrFile, ocrTiles, terminateOcr, tileImage, visionFile } from "../src/lib/dd/ocr";
import { compareFields, OCR_COMPARE_PATHS, parseMahaReraOcr } from "../src/lib/dd/ocr-parse";
import { extractDir, projectsRoot } from "../src/lib/dd/paths";
import { progressReporter } from "../src/lib/dd/progress";
import { flag, ids, opt, run } from "./dd-args";

async function evaluate(viewIds: string[]) {
  const files = readdirSync(projectsRoot());
  const totals = { refFields: 0, found: 0, correct: 0, wrong: 0 };
  for (const v of viewIds) {
    const img = files.find((f) => new RegExp(`project_view_${v}\\.png$`).test(f));
    if (!img) {
      console.log(`  ${v}: image not found`);
      continue;
    }
    const ref = JSON.parse(readFileSync(path.join(extractDir(), "json", `${v}.json`), "utf8"));
    const t0 = Date.now();
    const { width, height, tiles } = await tileImage(readFileSync(path.join(projectsRoot(), img)));
    const { words } = await ocrTiles(tiles);
    const parsed = parseMahaReraOcr(words, { file: img, viewId: v, width, height, tiles: tiles.length });
    const cmp = compareFields(parsed.payload, ref, OCR_COMPARE_PATHS, (p, x) => normalizeField(p, x).value);
    totals.refFields += cmp.refFields;
    totals.found += cmp.found;
    totals.correct += cmp.correct;
    totals.wrong += cmp.wrong;
    console.log(`  ${v}: ${cmp.correct}/${cmp.refFields} correct (${cmp.accuracy}%), ${cmp.found} found, ${cmp.wrong} wrong, precision ${cmp.precision}% — ${tiles.length} tiles, ${Date.now() - t0} ms`);
    for (const r of cmp.rows) if (r.ref != null && !r.match) console.log(`      ${r.path}: ocr=${JSON.stringify(r.ocr)} ref=${JSON.stringify(r.ref)}`);
  }
  const acc = totals.refFields ? Math.round((totals.correct / totals.refFields) * 1000) / 10 : 0;
  const prec = totals.found ? Math.round((totals.correct / totals.found) * 1000) / 10 : 0;
  console.log(`[dd:ocr] eval ${JSON.stringify({ ...totals, accuracy: acc, precision: prec })}`);
}

run(async () => {
  try {
    const ev = opt("eval");
    if (ev) return await evaluate(ev.split(/[.,]/).filter(Boolean));
    const engine = opt("engine") === "claude-vision" ? "claude-vision" : "tesseract";
    const mode = (opt("mode") ?? "missing") as "missing" | "failed" | "all";
    let list = await filesFor(mode, engine, ids("files"));
    if (flag("docs")) {
      const [docs] = await pool().query<RowDataPacket[]>("SELECT id FROM source_files WHERE kind IN ('pdf','document','spreadsheet') AND id IN (?)", [list.length ? list : [0]]);
      list = docs.map((d) => Number(d.id));
    }
    const limit = Number(opt("limit") ?? 0);
    if (limit > 0) list = list.slice(0, limit);
    const p = progressReporter(engine === "tesseract" ? "ocr" : "vision", list.length);
    const tally: Record<string, number> = {};
    for (const id of list) {
      const r = engine === "tesseract" ? await ocrFile(id) : await visionFile(id);
      tally[r.status] = (tally[r.status] ?? 0) + 1;
      p.tick(`#${id} ${r.status}${r.found != null ? ` ${r.found}/${r.expected} fields` : ""}${r.error ? ` (${r.error.slice(0, 120)})` : ""}`);
    }
    p.done(tally);
  } finally {
    await terminateOcr();
  }
});
