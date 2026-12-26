"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { assertRole } from "@/lib/authz";
import { publishImport, stageImport } from "@/lib/importer/run";

export type UploadState = { error?: string };

const MAX_BYTES = 25 * 1024 * 1024;

export async function uploadImportAction(_prev: UploadState, form: FormData): Promise<UploadState> {
  const user = await assertRole("admin");
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Choose a CSV file to upload." };
  if (!/\.csv$/i.test(file.name)) return { error: "Only .csv files are supported for the registry import." };
  if (file.size > MAX_BYTES) return { error: "File is larger than 25 MB." };
  let importId: number;
  try {
    ({ importId } = await stageImport(Buffer.from(await file.arrayBuffer()), file.name, user.id));
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Import failed." };
  }
  revalidatePath("/admin/imports");
  redirect(`/admin/imports/${importId}`);
}

export type PublishState = { error?: string; done?: boolean };

export async function publishImportAction(_prev: PublishState, form: FormData): Promise<PublishState> {
  const user = await assertRole("admin");
  const id = Number(form.get("importId"));
  if (!Number.isInteger(id) || id <= 0) return { error: "Invalid import id." };
  try {
    await publishImport(id, user.id);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Publish failed." };
  }
  revalidatePath(`/admin/imports/${id}`);
  revalidatePath("/admin");
  return { done: true };
}
