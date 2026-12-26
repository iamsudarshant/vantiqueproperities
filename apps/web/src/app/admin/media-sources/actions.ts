"use server";

import { revalidatePath } from "next/cache";
import { assertRole } from "@/lib/authz";
import { approveCandidate, rejectCandidate, resetCandidate, setCover } from "@/lib/media-sources/admin";

export type FormState = { ok?: boolean; message?: string };

const PATH = "/admin/media-sources";

async function run(fn: (userId: number) => Promise<string>): Promise<FormState> {
  try {
    const user = await assertRole("editor");
    const message = await fn(user.id);
    revalidatePath(PATH);
    return { ok: true, message };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Action failed." };
  }
}

const id = (form: FormData) => {
  const n = Number(form.get("candidateId"));
  if (!Number.isInteger(n) || n <= 0) throw new Error("Invalid request.");
  return n;
};

export async function approveCandidateAction(_: FormState, form: FormData): Promise<FormState> {
  return run((uid) => approveCandidate(id(form), String(form.get("note") ?? ""), form.get("confirm") === "yes", uid));
}

export async function candidateAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async (uid) => {
    const cid = id(form);
    switch (form.get("op")) {
      case "reject":
        return rejectCandidate(cid, String(form.get("note") ?? ""), uid);
      case "reset":
        return resetCandidate(cid, uid);
      case "cover":
        return setCover(cid, uid);
      default:
        throw new Error("Unknown action.");
    }
  });
}
