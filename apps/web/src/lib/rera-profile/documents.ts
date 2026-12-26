import "server-only";
import { createHash } from "node:crypto";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { deleteFile, putFile } from "../storage";
import { audit, history, inTx, loadRegistration, makeCtx, ValidationError, writeProv, type Ctx } from "./core";
import { extractPdfText, isPdf } from "./pdf";
import { hasQprValues, parseQpr, type QprParse } from "./qpr";
import { toIstIso } from "./validate";

/**
 * RERA document agent (Agent B). Editors download PDFs from the official MahaRERA page and upload them here
 * (no automated download: source_registry.maharera_documents = manual_only).
 *
 *  - 25 MB max, PDF magic bytes required, SHA-256 dedupe per project (rera_documents.uq_rd_sha).
 *  - Stored via putFile at raw/maharera_documents/{rera_id}/{IST timestamp}_{sha}.pdf (spec rule 8) + raw_evidence row.
 *  - Text layer extracted with unpdf → text_extracted / text_method 'pdf_text'. No text layer → ocr_status 'needed'
 *    (no OCR engine is installed).
 *  - QPR / Form 1-3 text → parseQpr → qpr row when a quarter and at least one value are clearly labelled.
 *  - Layout / sanctioned plans → media_assets (kind brochure_pdf, asset_type layout_plan, rights official_regulatory,
 *    display_approved 0: never public until an editor approves display). Page rasterising is not done (needs a canvas
 *    library that is not installed).
 */

export const DOC_CATEGORIES = [
  "qpr", "form1", "form2", "form3", "cc", "oc", "title_report", "encumbrance", "sanctioned_plan", "layout_plan", "registration_certificate", "other",
] as const;
export type DocCategory = (typeof DOC_CATEGORIES)[number];
export const DOC_CATEGORY_LABEL: Record<DocCategory, string> = {
  qpr: "Quarterly progress report (QPR)",
  form1: "Form 1 (architect's certificate)",
  form2: "Form 2 (engineer's certificate)",
  form3: "Form 3 (CA certificate)",
  cc: "Commencement certificate (CC)",
  oc: "Occupancy certificate (OC)",
  title_report: "Title report",
  encumbrance: "Encumbrance / loan document",
  sanctioned_plan: "Sanctioned plan",
  layout_plan: "Layout plan",
  registration_certificate: "Registration certificate",
  other: "Other",
};
const QPR_CATEGORIES = new Set<DocCategory>(["qpr", "form1", "form2", "form3"]);
const PLAN_CATEGORIES = new Set<DocCategory>(["layout_plan", "sanctioned_plan"]);

export const MAX_DOC_BYTES = 25 * 1024 * 1024;
export const DOCUMENT_SOURCE_NAME = "MahaRERA uploaded document";

export type DocMeta = {
  category: DocCategory;
  docName: string;
  uploadedOn: string | null;   // date shown on the MahaRERA document list (YYYY-MM-DD)
  sourceUrl?: string | null;
  sourceNote: string;
  userId: number | null;
  /** Provenance overrides (default 'MahaRERA uploaded document', 0.9). */
  sourceName?: string;
  confidence?: number;
};

export type UploadResult = {
  id: number;
  duplicate: boolean;
  pageCount: number | null;
  textMethod: "pdf_text" | "none" | null;
  ocrStatus: "not_needed" | "needed" | null;
  qpr: QprParse | null;
  qprSaved: string | null;
  mediaAssetId: number | null;
  messages: string[];
};

function checkMeta(m: DocMeta) {
  const errors: string[] = [];
  if (!DOC_CATEGORIES.includes(m.category)) errors.push("Choose a document category.");
  const name = String(m.docName ?? "").trim();
  if (name.length < 2 || name.length > 300) errors.push("Document name must be 2–300 characters (as shown on the MahaRERA page).");
  if (m.uploadedOn != null && m.uploadedOn !== "") {
    const d = new Date(`${m.uploadedOn}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(m.uploadedOn) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== m.uploadedOn) errors.push("Uploaded-on must be a valid date.");
  }
  if (m.sourceUrl && !/^https?:\/\/\S+$/i.test(m.sourceUrl.trim())) errors.push("Source URL must start with http:// or https://.");
  if (errors.length) throw new ValidationError({ errors, warnings: [] });
}

const docMeta = (m: DocMeta) => ({
  sourceNote: m.sourceNote, sourceUrl: m.sourceUrl ?? null, confidence: m.confidence ?? 0.9, sourceName: m.sourceName ?? DOCUMENT_SOURCE_NAME,
  extractionMethod: "manual" as const, userId: m.userId,
});

/** Index a document listed on the MahaRERA page without uploading the file (Agent A: index only). */
export async function indexDocument(reraIdRaw: string, m: DocMeta, conn?: PoolConnection): Promise<{ id: number; created: boolean }> {
  checkMeta(m);
  return inTx(async (c) => {
    const reg = await loadRegistration(c, reraIdRaw);
    const ctx = await makeCtx(c, reg.rera_id, docMeta(m));
    const [[dup]] = await c.query<RowDataPacket[]>(
      "SELECT id FROM rera_documents WHERE rera_id = ? AND doc_category = ? AND doc_name = ? AND uploaded_on <=> ? LIMIT 1",
      [reg.rera_id, m.category, m.docName.trim(), m.uploadedOn || null],
    );
    if (dup) {
      await writeProv(c, ctx, "rera_documents", `${reg.rera_id}:${dup.id}`, "index", { category: m.category, name: m.docName.trim(), uploadedOn: m.uploadedOn || null }, false);
      return { id: Number(dup.id), created: false };
    }
    const [r] = await c.query<ResultSetHeader>(
      "INSERT INTO rera_documents (rera_id, doc_category, doc_name, uploaded_on, source_url, fetch_status, added_by) VALUES (?, ?, ?, ?, ?, 'indexed', ?)",
      [reg.rera_id, m.category, m.docName.trim(), m.uploadedOn || null, m.sourceUrl?.trim() || null, m.userId],
    );
    await writeProv(c, ctx, "rera_documents", `${reg.rera_id}:${r.insertId}`, "index", { category: m.category, name: m.docName.trim(), uploadedOn: m.uploadedOn || null }, true);
    await audit(c, ctx, "rera.index_document", { id: r.insertId, category: m.category, docName: m.docName.trim(), uploadedOn: m.uploadedOn, sourceNote: ctx.note });
    return { id: r.insertId, created: true };
  }, conn);
}

function istStamp(d = new Date()) {
  return toIstIso(d).slice(0, 19).replace(/[-:]/g, "") + "IST"; // 20261117T201500IST (storage keys allow [a-z0-9/_.-] only)
}

/** Upload a PDF downloaded manually from MahaRERA. */
export async function uploadDocument(reraIdRaw: string, file: Buffer, m: DocMeta): Promise<UploadResult> {
  checkMeta(m);
  if (file.length === 0) throw new ValidationError({ errors: ["The file is empty."], warnings: [] });
  if (file.length > MAX_DOC_BYTES) throw new ValidationError({ errors: ["Files must be 25 MB or smaller."], warnings: [] });
  if (!isPdf(file)) throw new ValidationError({ errors: ["Only PDF files are accepted (the file does not start with %PDF-)."], warnings: [] });
  const sha = createHash("sha256").update(file).digest("hex");

  // Cheap dedupe before any parsing or storage.
  const pre = await inTx(async (c) => {
    const reg = await loadRegistration(c, reraIdRaw, false);
    const [[dup]] = await c.query<RowDataPacket[]>("SELECT id FROM rera_documents WHERE rera_id = ? AND sha256 = ?", [reg.rera_id, sha]);
    return { reraId: reg.rera_id, dupId: dup ? Number(dup.id) : null };
  });
  if (pre.dupId) {
    return { id: pre.dupId, duplicate: true, pageCount: null, textMethod: null, ocrStatus: null, qpr: null, qprSaved: null, mediaAssetId: null, messages: ["This file was already uploaded for this project; nothing changed."] };
  }

  const messages: string[] = [];
  let pageCount: number | null = null, text: string | null = null, textMethod: "pdf_text" | "none" | null = null, ocrStatus: "not_needed" | "needed" | null = null;
  let parseFailed = false;
  try {
    const t = await extractPdfText(file);
    pageCount = t.pageCount;
    if (t.hasTextLayer) {
      text = t.text.slice(0, 16_000_000);
      textMethod = "pdf_text";
      ocrStatus = "not_needed";
    } else {
      textMethod = "none";
      ocrStatus = "needed";
      messages.push("No text layer (scanned PDF). Marked OCR-needed: no OCR engine is installed, so read it manually.");
    }
  } catch (e) {
    parseFailed = true;
    messages.push(`Could not read the PDF text (${e instanceof Error ? e.message : "unknown error"}). The file is stored; enter values manually.`);
  }

  const fetchedAt = new Date();
  const key = `raw/maharera_documents/${pre.reraId}/${istStamp(fetchedAt)}_${sha.slice(0, 16)}.pdf`;
  await putFile(key, file, "application/pdf");
  try {
    return await inTx(async (c) => {
      const reg = await loadRegistration(c, pre.reraId);
      const ctx = await makeCtx(c, reg.rera_id, docMeta(m));
      // Raced duplicate?
      const [[dup]] = await c.query<RowDataPacket[]>("SELECT id FROM rera_documents WHERE rera_id = ? AND sha256 = ?", [reg.rera_id, sha]);
      if (dup) throw Object.assign(new Error("duplicate"), { dupId: Number(dup.id) });
      // Fill a matching index-only row if there is one, else insert.
      const [[idx]] = await c.query<RowDataPacket[]>(
        `SELECT id FROM rera_documents WHERE rera_id = ? AND doc_category = ? AND doc_name = ? AND sha256 IS NULL AND (uploaded_on <=> ? OR ? IS NULL) ORDER BY id LIMIT 1 FOR UPDATE`,
        [reg.rera_id, m.category, m.docName.trim(), m.uploadedOn || null, m.uploadedOn || null],
      );
      const fetchStatus = parseFailed ? "failed" : text ? "parsed" : "stored";
      let id: number;
      if (idx) {
        id = Number(idx.id);
        await c.query(
          `UPDATE rera_documents SET uploaded_on = COALESCE(?, uploaded_on), source_url = COALESCE(?, source_url), stored_path = ?, sha256 = ?, bytes = ?, page_count = ?,
                  text_extracted = ?, text_method = ?, ocr_status = ?, fetch_status = ?, added_by = COALESCE(?, added_by) WHERE id = ?`,
          [m.uploadedOn || null, m.sourceUrl?.trim() || null, key, sha, file.length, pageCount, text, textMethod, ocrStatus, fetchStatus, m.userId, id],
        );
        await history(c, ctx, "rera_documents", `${reg.rera_id}:${id}`, "sha256", null, sha);
      } else {
        const [r] = await c.query<ResultSetHeader>(
          `INSERT INTO rera_documents (rera_id, doc_category, doc_name, uploaded_on, source_url, stored_path, sha256, bytes, page_count, text_extracted, text_method, ocr_status, fetch_status, added_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [reg.rera_id, m.category, m.docName.trim(), m.uploadedOn || null, m.sourceUrl?.trim() || null, key, sha, file.length, pageCount, text, textMethod, ocrStatus, fetchStatus, m.userId],
        );
        id = r.insertId;
      }
      await c.query(
        "INSERT INTO raw_evidence (source, entity_id, fetched_at, path, sha256, mime, bytes) VALUES ('maharera_documents', ?, ?, ?, ?, 'application/pdf', ?)",
        [reg.rera_id, fetchedAt.toISOString().slice(0, 19).replace("T", " "), key, sha, file.length],
      );
      await writeProv(c, ctx, "rera_documents", `${reg.rera_id}:${id}`, "file", { sha256: sha, storedPath: key, fileName: m.docName.trim() }, true);

      // QPR values
      let qpr: QprParse | null = null, qprSaved: string | null = null;
      if (QPR_CATEGORIES.has(m.category) && text) {
        qpr = parseQpr(text);
        if (hasQprValues(qpr)) {
          qprSaved = qpr.quarter;
          await saveQpr(c, reg.rera_id, qpr, id, m);
          messages.push(`QPR values saved for ${qpr.quarter}.`);
        } else messages.push("No clearly labelled QPR values found; nothing written to the QPR table.");
      }

      // Plans → media asset (not public until display is approved)
      let mediaAssetId: number | null = null;
      if (PLAN_CATEGORIES.has(m.category)) {
        mediaAssetId = await registerPlanAsset(c, reg.project_id, key, sha, file.length, m, fetchedAt);
        messages.push("Registered as an official regulatory plan asset (hidden until an editor approves display). Page images were not rasterised.");
      }
      await audit(c, ctx, "rera.upload_document", {
        id, category: m.category, docName: m.docName.trim(), uploadedOn: m.uploadedOn, sha256: sha, bytes: file.length, pageCount, textMethod, ocrStatus,
        qprQuarter: qprSaved, mediaAssetId, sourceNote: ctx.note,
      });
      return { id, duplicate: false, pageCount, textMethod, ocrStatus, qpr, qprSaved, mediaAssetId, messages };
    });
  } catch (e) {
    const dupId = (e as { dupId?: number }).dupId;
    if (dupId == null) await deleteFile(key).catch(() => {});
    if (dupId != null) {
      return { id: dupId, duplicate: true, pageCount: null, textMethod: null, ocrStatus: null, qpr: null, qprSaved: null, mediaAssetId: null, messages: ["This file was already uploaded for this project; nothing changed."] };
    }
    throw e;
  }
}

async function saveQpr(c: PoolConnection, reraId: string, p: QprParse, docId: number, m: DocMeta) {
  const ctx: Ctx = await makeCtx(c, reraId, {
    sourceNote: `Parsed from ${m.docName.trim()} (rera_documents #${docId})`, sourceUrl: m.sourceUrl ?? null, confidence: 0.8,
    sourceName: "MahaRERA QPR document (text parser)", extractionMethod: "pdf_text", userId: m.userId,
  });
  const [[cur]] = await c.query<RowDataPacket[]>("SELECT * FROM qpr WHERE rera_id = ? AND quarter = ? FOR UPDATE", [reraId, p.quarter]);
  const vals = { construction_pct: p.constructionPct, units_booked: p.unitsBooked, funds_utilised: p.fundsUtilised };
  const entityId = `${reraId}:${p.quarter}`;
  if (!cur) {
    await c.query("INSERT INTO qpr (rera_id, quarter, construction_pct, units_booked, funds_utilised, source_doc_id) VALUES (?, ?, ?, ?, ?, ?)",
      [reraId, p.quarter, vals.construction_pct, vals.units_booked, vals.funds_utilised, docId]);
    for (const [f, v] of Object.entries(vals)) if (v != null) await writeProv(c, ctx, "qpr", entityId, f, v, true);
    return;
  }
  // Only fill/overwrite fields the parser found; never clear a value.
  const sets: string[] = [], params: unknown[] = [];
  for (const [f, v] of Object.entries(vals)) {
    if (v == null) continue;
    const old = cur[f] == null ? null : Number(cur[f]);
    if (old === v) {
      await writeProv(c, ctx, "qpr", entityId, f, v, false);
      continue;
    }
    await history(c, ctx, "qpr", entityId, f, old, v);
    sets.push(`${f} = ?`);
    params.push(v);
    await writeProv(c, ctx, "qpr", entityId, f, v, true);
  }
  if (sets.length) await c.query(`UPDATE qpr SET ${sets.join(", ")}, source_doc_id = ? WHERE id = ?`, [...params, docId, cur.id]);
}

async function registerPlanAsset(c: PoolConnection, projectId: number | null, key: string, sha: string, bytes: number, m: DocMeta, fetchedAt: Date): Promise<number> {
  const [[existing]] = await c.query<RowDataPacket[]>("SELECT id FROM media_assets WHERE sha256 = ?", [sha]);
  let id = existing ? Number(existing.id) : 0;
  if (!id) {
    const [r] = await c.query<ResultSetHeader>(
      `INSERT INTO media_assets (kind, asset_type, storage_key, external_url, mime, bytes, sha256, rights, rights_holder, attribution, source_name,
                                 display_approved, fetched_at, uploaded_by)
       VALUES ('brochure_pdf', 'layout_plan', ?, ?, 'application/pdf', ?, ?, 'official_regulatory', 'Promoter filing on MahaRERA', 'Source: MahaRERA',
               ?, 0, ?, ?)`,
      [key, m.sourceUrl?.trim() || null, bytes, sha, DOCUMENT_SOURCE_NAME, fetchedAt.toISOString().slice(0, 19).replace("T", " "), m.userId],
    );
    id = r.insertId;
  }
  if (projectId) await c.query("INSERT IGNORE INTO project_media (project_id, media_id, role, sort) VALUES (?, ?, 'layout_plan', 0)", [projectId, id]);
  return id;
}

/**
 * Remove a document row (history + audit kept). The stored file and its raw_evidence row are kept (spec rule 8:
 * raw evidence is never discarded), so a mistaken removal can be restored by re-uploading the same file.
 */
export async function removeDocument(reraIdRaw: string, docId: number, sourceNote: string, userId: number | null): Promise<void> {
  await inTx(async (c) => {
    const reg = await loadRegistration(c, reraIdRaw);
    const ctx = await makeCtx(c, reg.rera_id, { sourceNote, userId, sourceName: DOCUMENT_SOURCE_NAME });
    const [[d]] = await c.query<RowDataPacket[]>("SELECT id, doc_category, doc_name, uploaded_on, stored_path, sha256 FROM rera_documents WHERE id = ? AND rera_id = ? FOR UPDATE", [docId, reg.rera_id]);
    if (!d) throw new ValidationError({ errors: ["Document not found."], warnings: [] });
    await history(c, ctx, "rera_documents", `${reg.rera_id}:${docId}`, "_row", { category: d.doc_category, name: d.doc_name, uploadedOn: d.uploaded_on, sha256: d.sha256, storedPath: d.stored_path }, null);
    await c.query("DELETE FROM rera_documents WHERE id = ?", [docId]);
    await c.query("UPDATE field_provenance SET is_current = 0 WHERE entity_type = 'rera_documents' AND entity_id = ? AND is_current = 1", [`${reg.rera_id}:${docId}`]);
    await audit(c, ctx, "rera.remove_document", { id: docId, name: d.doc_name, reason: ctx.note });
  });
}
