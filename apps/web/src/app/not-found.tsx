import type { Metadata } from "next";
import Link from "next/link";
import { Buildings, Compass, MapTrifold } from "@/components/icons";
import { btn } from "@/components/ui";

export const metadata: Metadata = { title: "Page not found", robots: { index: false } };

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-[calc(100dvh-56px)] max-w-xl flex-col items-center justify-center px-4 py-12 text-center">
      <span aria-hidden className="grid h-12 w-12 place-items-center rounded-full bg-accent-soft text-accent">
        <Compass size={24} />
      </span>
      <p className="mt-4 text-xs font-semibold uppercase tracking-wide text-ink-2">Error 404</p>
      <h1 className="mt-1 text-2xl font-semibold text-ink md:text-3xl">Page not found</h1>
      <p className="mt-2 text-sm text-ink-2">
        This page doesn&apos;t exist or is no longer published. A project may have been merged with another registration or removed from the registry.
      </p>
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        <Link href="/" className={btn({ variant: "primary" })}>
          <MapTrifold size={20} aria-hidden />
          Explore the map
        </Link>
        <Link href="/developers" className={btn({ variant: "secondary" })}>
          <Buildings size={20} aria-hidden />
          Browse developers
        </Link>
      </div>
    </main>
  );
}
