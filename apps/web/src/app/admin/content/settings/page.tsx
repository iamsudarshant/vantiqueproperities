import type { Metadata } from "next";
import { PageHeader } from "@/components/admin/Page";
import { requireRole } from "@/lib/authz";
import { getSiteSettings } from "@/lib/content/settings";
import { SettingsForm } from "./SettingsForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Site settings" };

export default async function SettingsPage() {
  await requireRole("editor");
  const s = await getSiteSettings();
  return (
    <div className="space-y-6">
      <PageHeader
        back={{ href: "/admin/content", label: "Site content" }}
        title="Company & legal settings"
        description="These details appear on About, Contact, Privacy, Terms, Disclaimer and Careers. Enter only real, current details; a blank value is never shown publicly."
      />
      <p className="rounded-md border-l-2 border-indicative bg-indicative-soft px-3 py-2 text-sm text-indicative-strong">
        The legal pages must be reviewed by your lawyer before go-live. Set the effective dates and the review date once they have approved the text.
      </p>
      <SettingsForm initial={s} />
    </div>
  );
}
