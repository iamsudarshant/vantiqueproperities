import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { UserCircle } from "@/components/icons";
import { homeForRole, safeNext } from "@/lib/access";
import { getCurrentUser } from "@/lib/auth";
import { LoginForm } from "./LoginForm";
import { MpinLoginForm } from "./MpinLoginForm";

export const metadata: Metadata = { title: "Staff sign in", robots: { index: false } };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ method?: string; next?: string | string[] }> }) {
  const sp = await searchParams;
  // `next`: return-to path after sign-in, validated (same-origin path only; never //host, /\host or a scheme).
  const next = safeNext(sp.next);
  const user = await getCurrentUser();
  if (user) redirect(next ?? homeForRole(user.role));
  const useCode = sp.method === "code";
  const keepNext = next ? `next=${encodeURIComponent(next)}` : "";
  return (
    <main className="flex min-h-[calc(100dvh-56px)] items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="rounded-lg border border-line bg-surface p-6">
          <span aria-hidden className="grid h-10 w-10 place-items-center rounded-lg bg-accent-soft text-accent">
            <UserCircle size={24} />
          </span>
          <h1 className="mt-4 text-2xl font-semibold text-ink">Staff sign in</h1>
          {useCode ? (
            <>
              <p className="mb-5 mt-1 text-sm text-ink-2">If your email belongs to a Vantique staff account, we&apos;ll email you a one-time code.</p>
              <LoginForm next={next} />
              <p className="mt-5 border-t border-line pt-4 text-center text-sm">
                <Link href={keepNext ? `/login?${keepNext}` : "/login"} className="font-medium text-accent underline underline-offset-2 hover:text-ink">
                  Sign in with your MPIN instead
                </Link>
              </p>
            </>
          ) : (
            <>
              <p className="mb-5 mt-1 text-sm text-ink-2">Use your email or mobile number and your 6-digit MPIN.</p>
              <MpinLoginForm next={next} />
              <p className="mt-5 border-t border-line pt-4 text-center text-sm">
                <Link href={`/login?method=code${keepNext ? `&${keepNext}` : ""}`} className="font-medium text-accent underline underline-offset-2 hover:text-ink">
                  No MPIN? Get a one-time code by email
                </Link>
              </p>
            </>
          )}
        </div>
        <p className="mt-4 text-center text-sm text-ink-2" data-buyer-note>
          Sign-in is for Vantique staff only. Looking for a home?{" "}
          <Link href="/consultation" className="font-medium text-accent underline underline-offset-2 hover:text-ink">Request a free consultation</Link>, no account needed.
        </p>
      </div>
    </main>
  );
}
