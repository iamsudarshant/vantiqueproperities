"use server";

import { revalidatePath } from "next/cache";
import { assertRole } from "@/lib/authz";
import {
  upsertAgents, upsertBuildings, upsertDetails, upsertParking, upsertProfessionals, upsertUnitTypes, ValidationError, type CaptureMeta, type SaveResult,
} from "@/lib/rera-profile/core";
import { DOC_CATEGORIES, indexDocument, removeDocument, uploadDocument, type DocCategory } from "@/lib/rera-profile/documents";
import { normalizeReraId } from "@/lib/rera-profile/validate";
import { DETAIL_DEFS, parseValue, ROW_SECTIONS_CONFIG, type RowSectionKey } from "./fields";

export type CaptureState = { ok?: boolean; message?: string; warnings?: string[]; errors?: string[] };

async function run(reraId: string | null, fn: (userId: number) => Promise<CaptureState>): Promise<CaptureState> {
  try {
    const user = await assertRole("editor");
    if (!reraId) return { ok: false, message: "Invalid RERA ID." };
    const res = await fn(user.id);
    revalidatePath(`/admin/rera/${reraId}`);
    return res;
  } catch (e) {
    if (e instanceof ValidationError) return { ok: false, message: "Not saved. Fix the following:", errors: e.issues.errors, warnings: e.issues.warnings };
    return { ok: false, message: e instanceof Error ? e.message : "Failed." };
  }
}

function meta(form: FormData, userId: number): CaptureMeta {
  const conf = Number(form.get("confidence"));
  return {
    sourceNote: String(form.get("sourceNote") ?? ""),
    sourceUrl: String(form.get("sourceUrl") ?? "").trim() || null,
    confidence: conf === 0.7 ? 0.7 : 0.9,
    extractionMethod: "manual",
    userId,
  };
}

const summary = (r: SaveResult): CaptureState => {
  const parts = [
    r.inserted && `${r.inserted} added`, r.updated && `${r.updated} changed`, r.deleted && `${r.deleted} removed`, r.unchanged && `${r.unchanged} unchanged`,
  ].filter(Boolean);
  const conflicts = r.conflicts ? ` ${r.conflicts} conflict(s) with other sources logged (MahaRERA wins).` : "";
  return { ok: true, message: `Saved: ${parts.join(", ") || "no changes"}.${conflicts}`, warnings: r.warnings };
};

export async function saveDetailsAction(_: CaptureState, form: FormData): Promise<CaptureState> {
  const reraId = normalizeReraId(String(form.get("reraId") ?? ""));
  return run(reraId, async (uid) => {
    const input: Record<string, unknown> = {};
    const errors: string[] = [];
    for (const def of DETAIL_DEFS) {
      try {
        input[def.name] = parseValue(def, form.get(def.name));
      } catch (e) {
        errors.push((e as Error).message);
      }
    }
    if (typeof input.bank_ifsc === "string") input.bank_ifsc = input.bank_ifsc.toUpperCase();
    if (errors.length) return { ok: false, message: "Not saved. Fix the following:", errors };
    return summary(await upsertDetails(reraId!, input, meta(form, uid)));
  });
}

const SAVERS: Record<RowSectionKey, (reraId: string, rows: never[], m: CaptureMeta) => Promise<SaveResult>> = {
  buildings: upsertBuildings, unitTypes: upsertUnitTypes, parking: upsertParking, professionals: upsertProfessionals, agents: upsertAgents,
};

export async function saveRowsAction(_: CaptureState, form: FormData): Promise<CaptureState> {
  const reraId = normalizeReraId(String(form.get("reraId") ?? ""));
  const section = String(form.get("section")) as RowSectionKey;
  return run(reraId, async (uid) => {
    const cfg = ROW_SECTIONS_CONFIG[section];
    if (!cfg) return { ok: false, message: "Unknown section." };
    let raw: unknown;
    try {
      raw = JSON.parse(String(form.get("rows") ?? "[]"));
    } catch {
      return { ok: false, message: "Could not read the table. Reload the page." };
    }
    if (!Array.isArray(raw)) return { ok: false, message: "Could not read the table. Reload the page." };
    const errors: string[] = [];
    const rows = raw
      .filter((r) => r && typeof r === "object")
      // Ignore fully blank rows (an "Add row" that was never filled in).
      .filter((r: Record<string, unknown>) => cfg.columns.some((c) => String(r[c.name] ?? "").trim() !== ""))
      .map((r: Record<string, unknown>, i: number) => {
        const out: Record<string, unknown> = { id: r.id == null || r.id === "" ? null : Number(r.id) };
        for (const c of cfg.columns) {
          try {
            out[c.name] = parseValue(c, r[c.name]);
          } catch (e) {
            errors.push(`Row ${i + 1}: ${(e as Error).message}`);
          }
        }
        return out;
      });
    if (errors.length) return { ok: false, message: "Not saved. Fix the following:", errors };
    return summary(await SAVERS[section](reraId!, rows as never[], meta(form, uid)));
  });
}

function docMeta(form: FormData, userId: number) {
  const category = String(form.get("category") ?? "") as DocCategory;
  return {
    category: DOC_CATEGORIES.includes(category) ? category : ("" as DocCategory),
    docName: String(form.get("docName") ?? ""),
    uploadedOn: String(form.get("uploadedOn") ?? "").trim() || null,
    sourceUrl: String(form.get("sourceUrl") ?? "").trim() || null,
    sourceNote: String(form.get("sourceNote") ?? ""),
    userId,
  };
}

export async function uploadDocumentAction(_: CaptureState, form: FormData): Promise<CaptureState> {
  const reraId = normalizeReraId(String(form.get("reraId") ?? ""));
  return run(reraId, async (uid) => {
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) {
      const r = await indexDocument(reraId!, docMeta(form, uid));
      return { ok: true, message: r.created ? "Document indexed (no file attached)." : "This document is already indexed." };
    }
    const r = await uploadDocument(reraId!, Buffer.from(await file.arrayBuffer()), docMeta(form, uid));
    if (r.duplicate) return { ok: true, message: r.messages.join(" ") };
    const parts = [`Stored (${r.pageCount ?? "?"} page${r.pageCount === 1 ? "" : "s"}).`, ...r.messages];
    const warnings = r.qpr && !r.qprSaved ? r.qpr.notes : undefined;
    return { ok: true, message: parts.join(" "), warnings };
  });
}

export async function removeDocumentAction(_: CaptureState, form: FormData): Promise<CaptureState> {
  const reraId = normalizeReraId(String(form.get("reraId") ?? ""));
  return run(reraId, async (uid) => {
    await removeDocument(reraId!, Number(form.get("docId")), String(form.get("reason") ?? ""), uid);
    return { ok: true, message: "Document removed (file and history kept)." };
  });
}
