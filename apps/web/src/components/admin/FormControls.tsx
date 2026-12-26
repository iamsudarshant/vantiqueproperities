"use client";

import type { MouseEvent, ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { btn, type BtnSize, type BtnVariant } from "../ui";

/**
 * Submit button with a pending label ("Saving…") while its form's action runs.
 * `confirm` asks for confirmation first (destructive actions); cancelling stops the submit.
 * Pass icons as elements (`icon={<Check size={16} aria-hidden />}`) so server pages can use it too.
 */
export function SubmitButton({
  children,
  pendingLabel,
  variant = "primary",
  size = "md",
  icon,
  confirm,
  name,
  value,
  disabled,
  className = "",
}: {
  children: ReactNode;
  pendingLabel: string;
  variant?: BtnVariant;
  size?: BtnSize;
  icon?: ReactNode;
  confirm?: string;
  name?: string;
  value?: string;
  disabled?: boolean;
  className?: string;
}) {
  const { pending } = useFormStatus();
  const onClick = confirm
    ? (e: MouseEvent<HTMLButtonElement>) => {
        if (!window.confirm(confirm)) e.preventDefault();
      }
    : undefined;
  return (
    <button
      type="submit"
      name={name}
      value={value}
      disabled={pending || disabled}
      aria-disabled={pending || disabled || undefined}
      onClick={onClick}
      className={btn({ variant, size, className })}
    >
      {!pending && icon}
      {pending ? pendingLabel : children}
    </button>
  );
}
