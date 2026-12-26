import type { Metadata } from "next";
import { query } from "@/lib/db";
import { displayName } from "@/lib/format";
import { ConsultationForm } from "./ConsultationForm";
import { pageMeta } from "@/lib/seo/page-meta";

export const metadata: Metadata = pageMeta({
  title: "Request a consultation",
  description: "Tell us what you are looking for. A Vantique Properties advisor will call you back. No account needed.",
  alternates: { canonical: "/consultation" },
});

export default async function ConsultationPage({ searchParams }: { searchParams: Promise<{ project?: string | string[] }> }) {
  const sp = await searchParams;
  const slug = typeof sp.project === "string" && /^[a-z0-9-]{1,220}$/.test(sp.project) ? sp.project : null;
  const [p] = slug ? await query<{ slug: string; name: string }>("SELECT slug, name FROM projects WHERE slug = ? AND is_published = 1", [slug]).catch(() => []) : [];
  return (
    <main className="mx-auto max-w-2xl px-4 py-8">
      <h1 className="font-display text-3xl font-semibold text-ink">Request a free consultation</h1>
      <p className="mb-6 mt-2 text-ink-2">
        Share your name and mobile number and what you are looking for. A Vantique advisor will call you back. No account or password needed.
      </p>
      <ConsultationForm project={p ? { slug: p.slug, name: displayName(p.name) } : null} />
    </main>
  );
}
