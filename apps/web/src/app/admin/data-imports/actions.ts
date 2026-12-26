"use server";

import { revalidatePath } from "next/cache";
import { assertRole } from "@/lib/authz";
import { MAX_IMPORT_BYTES } from "@/lib/sources/csv";
import { addManualLitigation, importLitigationCsv, type LitigationImportResult } from "@/lib/sources/litigation";
import { addManualListing, importListingFeed, type ListingImportResult } from "@/lib/sources/market";
import { addReadyReckonerRate, importReadyReckonerCsv, type RrImportResult } from "@/lib/sources/ready-reckoner";

export type MsgState = { ok?: boolean; message?: string };
export type LitImportState = MsgState & { result?: LitigationImportResult };
export type FeedImportState = MsgState & { result?: ListingImportResult };
export type RrImportState = MsgState & { result?: RrImportResult };

const PATH = "/admin/data-imports";

async function readCsv(form: FormData): Promise<{ text: string; name: string }> {
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) throw new Error("Choose a CSV file.");
  if (!/\.csv$/i.test(file.name)) throw new Error("Only .csv files are accepted.");
  if (file.size > MAX_IMPORT_BYTES) throw new Error(`File is larger than ${MAX_IMPORT_BYTES / 1024 / 1024} MB.`);
  return { text: Buffer.from(await file.arrayBuffer()).toString("utf8"), name: file.name.slice(0, 200) };
}

const fail = (e: unknown) => ({ ok: false, message: e instanceof Error ? e.message : "Action failed." });
const str = (form: FormData, k: string) => String(form.get(k) ?? "");
const isDry = (form: FormData) => form.get("mode") !== "commit";

/* ---------- Litigation (editor) ---------- */

export async function importLitigationAction(_: LitImportState, form: FormData): Promise<LitImportState> {
  try {
    const user = await assertRole("editor");
    const { text, name } = await readCsv(form);
    const result = await importLitigationCsv(text, { dryRun: isDry(form), actorId: user.id, fileName: name });
    if (!result.dryRun) revalidatePath(PATH);
    return {
      ok: true, result,
      message: result.dryRun
        ? `Dry run: ${result.matched} of ${result.totalRows} row(s) would be stored (${result.pending} for review). Nothing written.`
        : `Imported: ${result.inserted} new, ${result.updated} updated; ${result.pending} sent to review.`,
    };
  } catch (e) {
    return fail(e);
  }
}

export async function addLitigationAction(_: MsgState, form: FormData): Promise<MsgState> {
  try {
    const user = await assertRole("editor");
    const r = await addManualLitigation(
      {
        forum: str(form, "forum"), caseNo: str(form, "caseNo"), filingDate: str(form, "filingDate"), nextDate: str(form, "nextDate"),
        parties: str(form, "parties"), status: str(form, "status"), sourceUrl: str(form, "sourceUrl"), target: str(form, "target"),
      },
      user.id,
    );
    revalidatePath(PATH);
    return { ok: true, message: `Saved case #${r.id} against ${r.label}.` };
  } catch (e) {
    return fail(e);
  }
}

/* ---------- Licensed listing feed (admin: confirms the licence) / manual listing (editor) ---------- */

export async function importFeedAction(_: FeedImportState, form: FormData): Promise<FeedImportState> {
  try {
    const user = await assertRole("admin");
    if (form.get("licenceConfirm") !== "yes") throw new Error("Confirm that the feed is supplied under a licence that permits this use.");
    const { text, name } = await readCsv(form);
    const result = await importListingFeed(text, { dryRun: isDry(form), actorId: user.id, licenceRef: str(form, "licenceRef"), fileName: name });
    if (!result.dryRun) revalidatePath(PATH);
    return {
      ok: true, result,
      message: result.dryRun
        ? `Dry run: ${result.accepted} row(s) accepted, ${result.rejected.length} rejected, ${result.conflicts} mismatch(es) with MahaRERA. Nothing written.`
        : `Imported: ${result.inserted} new, ${result.updated} updated; ${result.conflictsNew} new conflict(s) logged.`,
    };
  } catch (e) {
    return fail(e);
  }
}

export async function addListingAction(_: MsgState, form: FormData): Promise<MsgState> {
  try {
    const user = await assertRole("editor");
    const fields: Record<string, string> = {};
    for (const k of ["portal", "listing_url", "rera_no", "config_label", "carpet_sqft_claimed", "price_min", "price_max", "price_per_sqft", "possession_claimed", "amenities"]) {
      fields[k] = str(form, k);
    }
    const r = await addManualListing(fields, user.id);
    revalidatePath(PATH);
    return { ok: true, message: `Listing saved.${r.conflicts ? ` ${r.conflicts} mismatch(es) with MahaRERA are in the review queue.` : ""}` };
  } catch (e) {
    return fail(e);
  }
}

/* ---------- Ready reckoner (editor) ---------- */

export async function importRrAction(_: RrImportState, form: FormData): Promise<RrImportState> {
  try {
    const user = await assertRole("editor");
    const { text, name } = await readCsv(form);
    const result = await importReadyReckonerCsv(text, { dryRun: isDry(form), actorId: user.id, fileName: name });
    if (!result.dryRun) revalidatePath(PATH);
    return {
      ok: true, result,
      message: result.dryRun ? `Dry run: ${result.valid} valid row(s), ${result.errors.length} with errors. Nothing written.` : `Imported: ${result.inserted} new, ${result.updated} updated.`,
    };
  } catch (e) {
    return fail(e);
  }
}

export async function addRrAction(_: MsgState, form: FormData): Promise<MsgState> {
  try {
    const user = await assertRole("editor");
    const fields: Record<string, string> = {};
    for (const k of ["year", "district", "taluka", "village", "zone", "rate_per_sqm", "source_ref"]) fields[k] = str(form, k);
    const r = await addReadyReckonerRate(fields, user.id);
    revalidatePath(PATH);
    return { ok: true, message: r === "inserted" ? "Rate saved." : "Existing rate updated." };
  } catch (e) {
    return fail(e);
  }
}
