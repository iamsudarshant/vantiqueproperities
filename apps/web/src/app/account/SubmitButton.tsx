"use client";

import type { ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { Spinner } from "@/components/project/Spinner";

/** Submit button for server-action forms: disabled with a spinner + pending label while the action runs. */
export function SubmitButton({ children, pendingLabel, className, ariaLabel }: { children: ReactNode; pendingLabel: string; className: string; ariaLabel?: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} aria-busy={pending || undefined} aria-label={pending ? undefined : ariaLabel} className={className}>
      {pending ? (
        <>
          <Spinner />
          {pendingLabel}
        </>
      ) : (
        children
      )}
    </button>
  );
}
