"use client"; // Error boundaries must be Client Components

import Link from "next/link";
import { useEffect, useRef } from "react";
import { ArrowCounterClockwise, MapTrifold, Warning } from "@/components/icons";
import { btn } from "@/components/ui";
import { reportClientError } from "@/lib/errors/report-client";

export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const digest = error instanceof Error && "digest" in error && typeof error.digest === "string" ? error.digest : null;

  useEffect(() => {
    console.error(error);
    reportClientError(error, digest ?? undefined);
    heading.current?.focus();
  }, [error, digest]);

  return (
    <main className="mx-auto flex min-h-[calc(100dvh-56px)] max-w-xl flex-col items-center justify-center px-4 py-12 text-center">
      <span aria-hidden className="grid h-12 w-12 place-items-center rounded-full bg-danger-soft text-danger">
        <Warning size={24} />
      </span>
      <h1 ref={heading} tabIndex={-1} className="mt-4 text-2xl font-semibold text-ink outline-none md:text-3xl">
        Something went wrong
      </h1>
      <p className="mt-2 text-sm text-ink-2">We couldn&apos;t load this page. This is usually temporary; please try again.</p>
      {digest && <p className="mt-2 font-mono text-xs text-ink-3">Reference: {digest}</p>}
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        <button type="button" onClick={() => retry()} className={btn({ variant: "primary" })}>
          <ArrowCounterClockwise size={20} aria-hidden />
          Try again
        </button>
        <Link href="/" className={btn({ variant: "secondary" })}>
          <MapTrifold size={20} aria-hidden />
          Go to the map
        </Link>
      </div>
    </main>
  );
}
