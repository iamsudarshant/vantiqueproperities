"use client";

import { useActionState } from "react";
import { Field, FormMessage, hintId } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { CheckCircle, UploadSimple } from "@/components/icons";
import { cardCls } from "@/components/ui";
import { publishImportAction, uploadImportAction, type PublishState, type UploadState } from "./actions";

export function UploadForm() {
  const [state, action] = useActionState<UploadState, FormData>(uploadImportAction, {});
  return (
    <form action={action} className={`${cardCls} space-y-4 p-4 md:p-5`} aria-labelledby="upload-title">
      <div>
        <h2 id="upload-title" className="text-lg font-semibold text-ink">New import</h2>
        <p className="mt-0.5 text-sm text-ink-2">
          A dry run stages the file and shows what would change. Nothing goes live until you publish.
        </p>
      </div>
      <Field
        id="registry-csv"
        label="Registry CSV"
        required
        hint="AskRera “MahaRERA registered projects” export, .csv only, up to 25 MB."
      >
        <input
          id="registry-csv"
          name="file"
          type="file"
          accept=".csv,text/csv"
          required
          aria-describedby={hintId("registry-csv")}
          aria-invalid={state.error ? true : undefined}
          className="block w-full rounded-md border border-dashed border-line-strong bg-surface-2 p-2 text-sm text-ink-2 file:mr-3 file:rounded-md file:border-0 file:bg-surface file:px-3 file:py-2 file:text-sm file:font-semibold file:text-ink hover:file:bg-surface-3"
        />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Analysing…" icon={<UploadSimple size={20} aria-hidden />}>
          Upload &amp; dry run
        </SubmitButton>
        <FormMessage ok={false} message={state.error} />
      </div>
    </form>
  );
}

export function PublishForm({ importId }: { importId: number }) {
  const [state, action] = useActionState<PublishState, FormData>(publishImportAction, {});
  return (
    <div className="flex flex-wrap items-center gap-3">
      {!state.done && (
        <form action={action}>
          <input type="hidden" name="importId" value={importId} />
          <SubmitButton pendingLabel="Publishing…" icon={<CheckCircle size={20} aria-hidden />}>
            Publish import
          </SubmitButton>
        </form>
      )}
      <FormMessage
        ok={state.done}
        message={state.done ? "Published. The public map now reflects this snapshot." : state.error}
      />
    </div>
  );
}
