"use client";

import { useActionState, useState } from "react";
import { Field, FormMessage, hintId, RequiredNote } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { Plus } from "@/components/icons";
import { inputCls } from "@/components/ui";
import { createProjectAction } from "../field-actions";

type Area = { id: number; name: string; talukas: Array<{ id: number; name: string }> };

export function NewProjectForm({ developerId, builderId, areas, defaults }: {
  developerId: number | null; builderId: number | null; areas: Area[];
  defaults: { districtId: number | null; talukaId: number | null; projectType: string };
}) {
  const [s, action] = useActionState(createProjectAction, {});
  const [district, setDistrict] = useState<number | "">(defaults.districtId ?? "");
  const talukas = areas.find((a) => a.id === district)?.talukas ?? [];
  return (
    <form action={action} className="space-y-4" data-new-project>
      <RequiredNote />
      {developerId && <input type="hidden" name="developerId" value={developerId} />}
      {builderId && <input type="hidden" name="builderId" value={builderId} />}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="np-name" label="Project name" required>
          <input id="np-name" name="name" required minLength={2} maxLength={300} placeholder="e.g. Sunrise Heights Phase 3" className={inputCls} />
        </Field>
        <Field id="np-type" label="Type">
          <select id="np-type" name="projectType" defaultValue={defaults.projectType} className={inputCls}>
            <option value="residential">Residential</option>
            <option value="commercial">Commercial</option>
            <option value="mixed">Mixed use</option>
            <option value="plotted">Plotted</option>
            <option value="others">Other</option>
          </select>
        </Field>
        <Field id="np-district" label="District" required>
          <select id="np-district" name="districtId" required value={district} onChange={(e) => setDistrict(e.target.value ? Number(e.target.value) : "")} className={inputCls}>
            <option value="">Choose…</option>
            {areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </Field>
        <Field id="np-taluka" label="Taluka">
          <select id="np-taluka" name="talukaId" key={district} defaultValue={district === defaults.districtId ? defaults.talukaId ?? "" : ""} disabled={!talukas.length} className={inputCls}>
            <option value="">{talukas.length ? "Choose…" : "None listed"}</option>
            {talukas.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </Field>
        <Field id="np-address" label="Address / locality" hint="Street, locality and landmark.">
          <input id="np-address" name="address" maxLength={600} className={inputCls} aria-describedby={hintId("np-address")} />
        </Field>
        <Field id="np-pin" label="Pincode">
          <input id="np-pin" name="pincode" inputMode="numeric" pattern="4[0-9]{5}" maxLength={6} placeholder="400101" className={`${inputCls} tabular-nums`} />
        </Field>
        <Field id="np-desc" label="Description" hint="Original text only; do not copy the developer's marketing copy.">
          <textarea id="np-desc" name="description" rows={3} maxLength={5000} className={inputCls} aria-describedby={hintId("np-desc")} />
        </Field>
        <Field id="np-src" label="Source" required hint="Where this comes from: site visit, developer brochure, launch email…">
          <input id="np-src" name="sourceNote" required minLength={5} maxLength={1000} placeholder="e.g. Site visit and sales office, 16 Dec 2026" className={inputCls} aria-describedby={hintId("np-src")} />
        </Field>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-2">Saved as a draft (not public). Next you place the pin on the map.</p>
        <SubmitButton pendingLabel="Creating…" icon={<Plus size={20} aria-hidden />}>Create draft project</SubmitButton>
      </div>
      <FormMessage ok={s.ok} message={s.message} />
    </form>
  );
}
