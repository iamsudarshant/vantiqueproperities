import { requireRole } from "@/lib/authz";
import { notFound } from "next/navigation";
import { ImportStatusBadge, PageHeader } from "@/components/admin/Page";
import { KeyValueTable, Stat, StatGrid } from "@/components/admin/Stat";
import { Info, Warning } from "@/components/icons";
import { cardCls } from "@/components/ui";
import { getCurrentUser, hasRole } from "@/lib/auth";
import { query } from "@/lib/db";
import type { DryRunStats, PublishStats } from "@/lib/importer/run";
import { qaLabel } from "@/lib/qa-flags";
import { PublishForm } from "../ImportForms";

export const dynamic = "force-dynamic";

export default async function ImportDetail({ params }: { params: Promise<{ id: string }> }) {
  await requireRole("editor");
  const { id } = await params;
  const importId = Number(id);
  if (!Number.isInteger(importId)) notFound();
  const [imp] = await query<{ id: number; file_name: string; status: string; stats_json: string; created_at: string; source: string; attribution: string | null }>(
    `SELECT i.id, i.file_name, i.status, i.stats_json, i.created_at, s.name source, s.attribution
       FROM imports i JOIN sources s ON s.id = i.source_id WHERE i.id = ?`,
    [importId],
  );
  if (!imp) notFound();
  const stats = JSON.parse(imp.stats_json) as DryRunStats & { publish?: PublishStats };
  const user = await getCurrentUser();
  const isAdmin = hasRole(user, "admin");
  const sortDesc = (o: Record<string, number>) => Object.entries(o).sort((a, b) => b[1] - a[1]);
  const isDryRun = imp.status === "dry_run";

  return (
    <div className="space-y-6">
      <PageHeader
        back={{ href: "/admin/imports", label: "Imports" }}
        title={`Import #${imp.id}`}
        description={`Source: ${imp.source}${imp.attribution ? ` (${imp.attribution})` : ""}`}
      >
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-2">
          <ImportStatusBadge status={imp.status} />
          <span className="wrap-anywhere">{imp.file_name}</span>
          <span>Snapshot <span className="tabular-nums">{stats.asOf ?? "Unavailable"}</span></span>
          <span className="tabular-nums">{imp.created_at} UTC</span>
        </div>
      </PageHeader>

      {stats.previouslyPublishedSameFile && isDryRun && (
        <p className="flex items-start gap-2 rounded-lg border border-indicative/30 bg-indicative-soft px-4 py-3 text-sm text-indicative-strong">
          <Warning size={20} aria-hidden className="shrink-0" />
          <span>This exact file has already been published. Publishing again only refreshes snapshot dates.</span>
        </p>
      )}

      {isDryRun && (
        <div className={`${cardCls} flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between`}>
          <div className="flex items-start gap-2 text-sm text-ink-2">
            <Info size={20} aria-hidden className="shrink-0 text-ink-3" />
            <p>
              <span className="font-semibold text-ink">Not live yet.</span> Check the numbers below.
              {isAdmin ? " Publishing applies new and changed registrations to the public map." : " Only an admin can publish this import."}
            </p>
          </div>
          {isAdmin && <PublishForm importId={imp.id} />}
        </div>
      )}

      <StatGrid cols={4}>
        <Stat label="Rows in file" value={stats.totalRows} hint={`${stats.outOfScope.toLocaleString("en-IN")} outside MMR scope`} />
        <Stat label="In MMR scope" value={stats.inScope} />
        <Stat label="New registrations" value={stats.newRegistrations} />
        <Stat label="Changed" value={stats.changedRegistrations} hint={`${stats.unchangedRegistrations.toLocaleString("en-IN")} unchanged`} />
        <Stat label="Invalid rows" value={stats.invalidRows} tone={stats.invalidRows ? "danger" : "default"} />
        <Stat label="Duplicate IDs" value={stats.duplicateIds} />
        <Stat label="Missing from snapshot" value={stats.missingFromSnapshot} hint="Flagged, never deleted" />
        <Stat label="Unmapped talukas" value={Object.values(stats.unmappedTalukas).reduce((a, b) => a + b, 0)} hint="Linked to district only" />
      </StatGrid>

      {stats.publish && (
        <KeyValueTable caption="Publish result" rows={Object.entries(stats.publish).map(([k, v]) => [k.replace(/([A-Z])/g, " $1").toLowerCase(), v])} />
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <KeyValueTable caption="Data-quality flags (kept on records, shown to admins)" rows={sortDesc(stats.qaFlags).map(([k, v]) => [qaLabel(k), v])} />
        <KeyValueTable caption="Changes by field" rows={sortDesc(stats.changesByField as Record<string, number>)} />
        <KeyValueTable caption="By district" rows={sortDesc(stats.byDistrict)} />
        <KeyValueTable caption="By status" rows={sortDesc(stats.byStatus)} />
        <KeyValueTable caption="Raw district / taluka strings with no taluka mapping" rows={sortDesc(stats.unmappedTalukas)} />
        <KeyValueTable caption="Invalid rows (first 20)" rows={stats.errorsSample.map((e) => [`row ${e.rowNum} ${e.reraId}`, e.error])} />
      </div>
    </div>
  );
}
