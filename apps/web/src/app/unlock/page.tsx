import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { LockSimple } from "@/components/icons";
import { UnlockForm } from "@/components/edit/UnlockForm";
import { getCurrentUser } from "@/lib/auth";
import { safeAdminNext } from "@/lib/safe-next";

export const metadata: Metadata = { title: "Confirm your MPIN", robots: { index: false } };
export const dynamic = "force-dynamic";

/** MPIN confirmation before editing project details (lib/edit-unlock). Staff only. */
export default async function UnlockPage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  const sp = await searchParams;
  const next = safeAdminNext(typeof sp.next === "string" ? sp.next : "");
  const user = await getCurrentUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(next)}`);
  return (
    <main className="mx-auto max-w-sm px-4 py-10" data-unlock-page>
      <h1 className="flex items-center gap-2 font-display text-2xl font-semibold text-ink"><LockSimple size={24} aria-hidden /> Confirm your MPIN</h1>
      <p className="mb-6 mt-2 text-sm text-ink-2">
        For security, confirm your MPIN before editing project details. It stays confirmed for 30 minutes on this device.
      </p>
      <UnlockForm next={next} />
    </main>
  );
}
