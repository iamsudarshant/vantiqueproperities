import Link from "next/link";
import { notFound } from "next/navigation";
import { ManualChecksPanel } from "@/components/admin/ManualChecks";
import { PageHeader } from "@/components/admin/Page";
import { hasRole } from "@/lib/auth";
import { requireRole } from "@/lib/authz";
import { getManualChecks } from "@/lib/dd/manual-checks";
import { normalizeReraId } from "@/lib/rera-profile/validate";

export const dynamic = "force-dynamic";
export const metadata = { title: "Manual checks" };

/**
 * Team-only manual due-diligence checks for one registration (agents and above; the full RERA capture page needs
 * editor). Same panel as the "Manual checks" section of /admin/rera/[reraId].
 */
export default async function ManualChecksPage({ params }: { params: Promise<{ reraId: string }> }) {
  const user = await requireRole("agent");
  const reraId = normalizeReraId(decodeURIComponent((await params).reraId));
  if (!reraId) notFound();
  const data = await getManualChecks(reraId).catch(() => null);
  if (!data) notFound();
  return (
    <div className="space-y-6">
      <PageHeader
        back={hasRole(user, "editor") ? { href: `/admin/rera/${reraId}`, label: "RERA capture" } : undefined}
        title={`Manual checks: ${data.reg.name}`}
        description="Court-record search, MCA charges, research findings and the review of pending records. Each save is audited and recomputes this registration's risk; the verdict is shown to the team only."
      >
        <p className="mt-2 flex flex-wrap items-center gap-3 text-sm text-ink-2">
          <span className="font-mono font-medium text-ink">{reraId}</span>
          {data.reg.developerName && <span>Promoter: {data.reg.developerName}</span>}
          {data.reg.projectSlug && <Link href={`/projects/${data.reg.projectSlug}#m-final`} className="font-medium text-accent underline underline-offset-2">Open the dossier</Link>}
        </p>
      </PageHeader>
      <ManualChecksPanel data={data} />
    </div>
  );
}
