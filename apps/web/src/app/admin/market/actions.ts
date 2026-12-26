"use server";

import { revalidatePath } from "next/cache";
import { assertRole } from "@/lib/authz";
import { CONFIG_ROWS } from "@/lib/market/form";
import { dismissNewProject } from "@/lib/market/listing-extra";
import { saveManualEntry, withdrawManualEntry, type ManualConfigInput } from "@/lib/market/store";

export type MarketMsg = { ok?: boolean; message?: string; savedAt?: number };

/** Sales agents and above may capture market data (owner decision 2026-11-17); withdrawing stays editor+. */
const MIN_ROLE = "agent" as const;
const WITHDRAW_ROLE = "editor" as const;


const str = (form: FormData, k: string) => String(form.get(k) ?? "");
const fail = (e: unknown): MarketMsg => ({ ok: false, message: e instanceof Error ? e.message : "Action failed." });

export async function saveMarketEntryAction(_: MarketMsg, form: FormData): Promise<MarketMsg> {
  try {
    const user = await assertRole(MIN_ROLE);
    const projectId = Number(str(form, "projectId"));
    if (!Number.isInteger(projectId) || projectId <= 0) throw new Error("Pick a project first.");
    const configs: ManualConfigInput[] = [];
    for (let k = 0; k < CONFIG_ROWS; k++) {
      configs.push({
        label: str(form, `cfg${k}_label`), carpetMin: str(form, `cfg${k}_cmin`), carpetMax: str(form, `cfg${k}_cmax`),
        unit: str(form, `cfg${k}_unit`) === "sqm" ? "sqm" : "sqft", priceMin: str(form, `cfg${k}_pmin`), priceMax: str(form, `cfg${k}_pmax`),
      });
    }
    const r = await saveManualEntry(
      {
        projectId, sourceCode: str(form, "sourceCode"), sourceUrl: str(form, "sourceUrl"), observedOn: str(form, "observedOn"),
        priceMin: str(form, "priceMin"), priceMax: str(form, "priceMax"), priceOnRequest: form.get("priceOnRequest") === "on",
        priceBasis: str(form, "priceBasis"), possession: str(form, "possession"), notes: str(form, "notes"), configs,
        reraShownOnPage: form.get("reraShownOnPage") === "on", confirmed: form.get("confirmed") === "on",
      },
      user.id,
    );
    revalidatePath("/admin/market");
    const shown = r.isPublic
      ? r.price
        ? ` Public price now: ${r.price.label}.`
        : " It will be shown publicly with its source and date."
      : " Internal reference only: this source's terms do not allow showing it publicly.";
    const conflicts = r.conflicts ? ` ${r.conflicts} difference(s) from the MahaRERA filing logged in the review queue.` : "";
    return { ok: true, savedAt: Date.now(), message: `Saved ${r.rows} row(s).${shown}${conflicts}` };
  } catch (e) {
    return fail(e);
  }
}

export async function withdrawMarketEntryAction(_: MarketMsg, form: FormData): Promise<MarketMsg> {
  try {
    const user = await assertRole(WITHDRAW_ROLE);
    await withdrawManualEntry(str(form, "group"), user.id, str(form, "reason"));
    revalidatePath("/admin/market");
    return { ok: true, message: "Entry withdrawn (kept in the audit log)." };
  } catch (e) {
    return fail(e);
  }
}

/** Dismiss a project seen on a portal under a MahaRERA number we do not hold (editor+). */
export async function dismissNewProjectAction(_: MarketMsg, form: FormData): Promise<MarketMsg> {
  try {
    const user = await assertRole(WITHDRAW_ROLE);
    const reraId = str(form, "reraId").trim().toUpperCase();
    if (!/^P\d{11}$/.test(reraId)) throw new Error("Unknown registration number.");
    await dismissNewProject(reraId, user.id);
    revalidatePath("/admin/market");
    return { ok: true, message: "Dismissed." };
  } catch (e) {
    return fail(e);
  }
}
