import type { Metadata } from "next";
import { SavedList } from "./SavedList";

export const metadata: Metadata = { title: "Saved on this device", robots: { index: false } };

export default function SavedPage() {
  return (
    <main className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="font-display text-2xl font-semibold text-ink">Saved on this device</h1>
      <p className="mt-1 text-sm text-ink-2">
        Projects and searches you save are kept in this browser only. No account is needed, and nothing is sent to us.
      </p>
      <SavedList />
    </main>
  );
}
