import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, ShieldCheck, SignOut, Warning } from "@/components/icons";
import { btn, cardCls } from "@/components/ui";
import { getCurrentUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { ChangeMpinForm } from "./ChangeMpinForm";
import { signOutAction } from "../../login/actions";
import { SubmitButton } from "../SubmitButton";

export const metadata: Metadata = { title: "Your account", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function SecurityPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const [row] = await query<{ has_mpin: number; mpin_set_at: string | null }>(
    "SELECT mpin_hash IS NOT NULL has_mpin, mpin_set_at FROM users WHERE id = ?",
    [user.id],
  );
  const hasMpin = Number(row?.has_mpin) === 1;
  return (
    <main className="mx-auto max-w-xl space-y-6 px-4 py-8 pb-24">
      <div className="flex flex-wrap items-center justify-between gap-3" data-account-head>
        <Link href={user.mustChangeMpin ? "/account/security" : "/admin"} className="inline-flex items-center gap-1.5 text-sm font-medium text-accent underline underline-offset-2 hover:text-ink">
          <ArrowLeft size={16} aria-hidden />
          Admin area
        </Link>
        <form action={signOutAction}>
          <SubmitButton pendingLabel="Signing out…" className={btn({ variant: "secondary", size: "sm" })}>
            <SignOut size={18} aria-hidden />
            Sign out
          </SubmitButton>
        </form>
      </div>
      <p className="text-sm text-ink-2">Signed in as <span className="font-medium text-ink">{user.fullName ?? user.label}</span> ({user.role}).</p>
      <section aria-labelledby="mpin-heading" className={`${cardCls} p-4 md:p-6`}>
        <div className="flex items-center gap-3">
          <span aria-hidden className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent">
            <ShieldCheck size={24} />
          </span>
          <div>
            <h1 id="mpin-heading" className="text-2xl font-semibold text-ink">Change MPIN</h1>
            <p className="text-sm text-ink-2">
              {hasMpin ? `Last set ${row?.mpin_set_at ? `${row.mpin_set_at.slice(0, 10)} (UTC)` : "–"}.` : "MPIN sign-in is not set up for this account."}
            </p>
          </div>
        </div>
        {user.mustChangeMpin && (
          <p role="alert" className="mt-4 flex items-start gap-2 rounded-md border border-indicative/30 bg-indicative-soft px-3 py-2 text-sm text-ink">
            <Warning size={20} weight="fill" className="shrink-0 text-indicative" aria-hidden />
            An admin set a temporary MPIN for you. Choose a new MPIN before continuing.
          </p>
        )}
        <div className="mt-5">
          {hasMpin ? (
            <ChangeMpinForm />
          ) : (
            <p className="text-sm text-ink-2">Ask an admin to set a temporary MPIN for you from Admin → Users. You can then change it here.</p>
          )}
        </div>
        <p className="mt-5 border-t border-line pt-4 text-xs text-ink-2">
          Changing your MPIN signs you out on every other device. Never share your MPIN; staff will never ask for it.
        </p>
      </section>
    </main>
  );
}
