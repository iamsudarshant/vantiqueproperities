import "server-only";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";
import { classify, detectMahaReraPage, kindForExt, viewIdFromName } from "./classify";
import { projectsRoot } from "./paths";

/**
 * Stage 1 (discovery): recursive inventory of VPapp/projects into source_files. Idempotent:
 *  - same path + same sha256 → only last_seen changes;
 *  - changed content → sha/bytes/mtime updated and status back to 'new' (old extractions stay, keyed by their payload);
 *  - exact duplicates (same sha256) → duplicate_of = the first file (lowest id), status 'duplicate';
 *  - files that disappeared → status 'missing' (rows are never deleted).
 * Images are classified by content (MahaRERA page detector on the text of their latest extraction); until an
 * extraction exists they stay 'image_unclassified'. Archives are listed, never opened or executed.
 */

export type ScanSummary = { files: number; inserted: number; changed: number; unchanged: number; duplicates: number; missing: number; byKind: Record<string, number> };

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash("sha256");
    createReadStream(file).on("data", (b) => h.update(b)).on("error", reject).on("end", () => resolve(h.digest("hex")));
  });
}

const sqlTime = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");

/** Text used for content classification: latest OCR text, else the transcription payload. */
async function contentText(fileId: number): Promise<{ text: string | null; reg: string | null }> {
  const [[r]] = await pool().query<RowDataPacket[]>(
    `SELECT ocr_text, payload, registration_no FROM file_extractions WHERE file_id = ? AND status IN ('ok','partial')
      ORDER BY (engine = 'claude-verifier') ASC, id DESC LIMIT 1`, [fileId],
  );
  if (!r) return { text: null, reg: null };
  let text: string | null = r.ocr_text ?? null;
  if (!text && r.payload) {
    // A transcription payload carries the page labels as keys; flatten keys + values to text for the detector.
    const p = JSON.parse(r.payload) as Record<string, unknown>;
    const parts: string[] = [];
    const visit = (v: unknown, k = "") => {
      if (k) parts.push(k.replace(/([A-Z])/g, " $1"));
      if (v && typeof v === "object") for (const [kk, vv] of Object.entries(v)) visit(vv, Array.isArray(v) ? "" : kk);
      else if (v != null) parts.push(String(v));
    };
    visit(p);
    text = parts.join(" ");
  }
  return { text, reg: r.registration_no ?? null };
}

/** Re-run content classification for one file (after OCR / import). */
export async function reclassify(fileId: number): Promise<string> {
  const [[f]] = await pool().query<RowDataPacket[]>("SELECT kind, status FROM source_files WHERE id = ?", [fileId]);
  if (!f) throw new Error("File not found.");
  const { text, reg } = await contentText(fileId);
  const cls = classify(f.kind, text);
  const detected = text ? detectMahaReraPage(text).registrationNo : null;
  await pool().query("UPDATE source_files SET classification = ?, related_rera_id = COALESCE(?, related_rera_id) WHERE id = ?", [cls, reg ?? detected, fileId]);
  return cls;
}

export async function scanProjects(opts: { root?: string; onStart?: (total: number) => void; onFile?: (rel: string) => void } = {}): Promise<ScanSummary> {
  const root = opts.root ?? projectsRoot();
  const files = (await walk(root)).sort();
  opts.onStart?.(files.length);
  const sum: ScanSummary = { files: files.length, inserted: 0, changed: 0, unchanged: 0, duplicates: 0, missing: 0, byKind: {} };
  const seen: number[] = [];
  for (const abs of files) {
    const rel = path.relative(root, abs).split(path.sep).join("/");
    const st = await stat(abs);
    const ext = path.extname(abs).toLowerCase();
    const kind = kindForExt(ext);
    sum.byKind[kind] = (sum.byKind[kind] ?? 0) + 1;
    const sha = await sha256File(abs);
    const [[cur]] = await pool().query<RowDataPacket[]>("SELECT id, sha256 FROM source_files WHERE rel_path = ?", [rel]);
    if (!cur) {
      const [res] = await pool().query<ResultSetHeader>(
        `INSERT INTO source_files (rel_path, ext, kind, bytes, sha256, mtime, classification, view_id, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [rel, ext.slice(0, 16), kind, st.size, sha, sqlTime(st.mtime), classify(kind, null), viewIdFromName(rel), kind === "archive" ? "skipped" : "new"],
      );
      seen.push(res.insertId);
      sum.inserted++;
    } else if (cur.sha256 !== sha) {
      await pool().query(
        "UPDATE source_files SET sha256 = ?, bytes = ?, mtime = ?, status = 'new', error = NULL, duplicate_of = NULL, last_seen = UTC_TIMESTAMP() WHERE id = ?",
        [sha, st.size, sqlTime(st.mtime), cur.id],
      );
      seen.push(Number(cur.id));
      sum.changed++;
    } else {
      await pool().query("UPDATE source_files SET last_seen = UTC_TIMESTAMP(), status = IF(status = 'missing', 'new', status) WHERE id = ?", [cur.id]);
      seen.push(Number(cur.id));
      sum.unchanged++;
    }
    opts.onFile?.(rel);
  }

  // Missing files (never deleted: L1 rows point at them).
  if (seen.length) {
    const [m] = await pool().query<ResultSetHeader>(`UPDATE source_files SET status = 'missing' WHERE id NOT IN (?) AND status <> 'missing'`, [seen]);
    sum.missing = m.affectedRows;
  } else {
    const [m] = await pool().query<ResultSetHeader>("UPDATE source_files SET status = 'missing' WHERE status <> 'missing'");
    sum.missing = m.affectedRows;
  }

  // Exact duplicates by sha256 (canonical = lowest id among present files).
  const [groups] = await pool().query<RowDataPacket[]>(
    `SELECT sha256, MIN(id) canon FROM source_files WHERE status <> 'missing' GROUP BY sha256 HAVING COUNT(*) > 1`,
  );
  await pool().query("UPDATE source_files SET duplicate_of = NULL WHERE duplicate_of IS NOT NULL AND status <> 'missing'");
  for (const g of groups) {
    const [r] = await pool().query<ResultSetHeader>(
      "UPDATE source_files SET duplicate_of = ?, status = 'duplicate' WHERE sha256 = ? AND id <> ? AND status <> 'missing'", [g.canon, g.sha256, g.canon],
    );
    sum.duplicates += r.affectedRows;
  }
  // A file that stopped being a duplicate goes back to 'new'.
  await pool().query("UPDATE source_files SET status = 'new' WHERE status = 'duplicate' AND duplicate_of IS NULL");

  // Content classification for files that already have extractions.
  const [withExt] = await pool().query<RowDataPacket[]>("SELECT DISTINCT file_id FROM file_extractions");
  for (const r of withExt) await reclassify(Number(r.file_id));
  // Exact duplicates share their canonical file's classification and registration.
  await pool().query(
    `UPDATE source_files d
        SET classification = c.classification, related_rera_id = COALESCE(d.related_rera_id, c.related_rera_id)
       FROM source_files c
      WHERE c.id = d.duplicate_of AND d.status = 'duplicate'`,
  );

  await pool().query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (NULL, 'dd.scan', 'source_files', ?, ?)", [
    root.slice(-64), JSON.stringify(sum),
  ]);
  return sum;
}
