import { Badge, PageHeader, SectionCard, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { Stat, StatGrid } from "@/components/admin/Stat";
import { ActionForm } from "@/components/crm/ActionForm";
import { CheckCircle } from "@/components/icons";
import { EmptyState } from "@/components/ui";
import { requireRole } from "@/lib/authz";
import { query } from "@/lib/db";
import { resolveError } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Errors" };

type Row = {
  id: number; source: "server" | "client"; message: string; stack: string | null; path: string | null; digest: string | null;
  occurrences: number; first_seen: string; last_seen: string; resolved_at: string | null;
};

/** Error tracking (lib/errors/track): server and browser errors grouped by fingerprint, newest first. */
export default async function ErrorsPage({ searchParams }: { searchParams: Promise<{ all?: string }> }) {
  await requireRole("admin");
  const all = (await searchParams).all === "1";
  const [rows, [totals]] = await Promise.all([
    query<Row>(
      `SELECT id, source, message, stack, path, digest, occurrences, first_seen, last_seen, resolved_at FROM app_errors
        ${all ? "" : "WHERE resolved_at IS NULL"} ORDER BY last_seen DESC LIMIT 200`,
    ),
    query<{ open: number; day: number; server: number; client: number }>(
      `SELECT COUNT(*) FILTER (WHERE resolved_at IS NULL) open,
              COALESCE(SUM(occurrences) FILTER (WHERE last_seen > utc_timestamp() - INTERVAL '1 day'), 0) day,
              COUNT(*) FILTER (WHERE resolved_at IS NULL AND source = 'server') server,
              COUNT(*) FILTER (WHERE resolved_at IS NULL AND source = 'client') client
         FROM app_errors`,
    ),
  ]);
  const n = (v: unknown) => Number(v ?? 0).toLocaleString("en-IN");
  return (
    <div className="space-y-6">
      <PageHeader
        title="Errors"
        description="Unhandled server errors and browser errors, grouped. An error marked resolved reopens if it happens again. Each one is also in the app logs (Coolify)."
        actions={<a href={all ? "/admin/errors" : "/admin/errors?all=1"} className="text-sm font-medium text-accent underline">{all ? "Show open only" : "Show resolved too"}</a>}
      />
      <StatGrid>
        <Stat label="Open groups" value={n(totals?.open)} />
        <Stat label="Occurrences, last 24 h" value={n(totals?.day)} />
        <Stat label="Server (open)" value={n(totals?.server)} />
        <Stat label="Browser (open)" value={n(totals?.client)} />
      </StatGrid>
      <SectionCard title={all ? "All error groups" : "Open error groups"}>
        {rows.length === 0 ? (
          <EmptyState icon={CheckCircle} title="No open errors">Nothing has gone wrong since the last check. New errors appear here within seconds.</EmptyState>
        ) : (
          <div className={tableWrapCls}>
            <table className={tableCls}>
              <thead>
                <tr>
                  <th className={thCls}>Error</th>
                  <th className={thCls}>Where</th>
                  <th className={thCls}>Count</th>
                  <th className={thCls}>Last seen (UTC)</th>
                  <th className={thCls}><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className={tbodyCls}>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className={`${tdCls} max-w-[520px]`}>
                      <div className="flex items-start gap-2">
                        <Badge tone={r.source === "server" ? "danger" : "indicative"}>{r.source === "server" ? "Server" : "Browser"}</Badge>
                        {r.resolved_at && <Badge tone="verified">Resolved</Badge>}
                      </div>
                      <p className="mt-1 break-words font-medium text-ink">{r.message}</p>
                      {r.stack && (
                        <details className="mt-1">
                          <summary className="cursor-pointer text-xs text-ink-3">Stack trace</summary>
                          <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded bg-surface-2 p-2 font-mono text-[11px] text-ink-2">{r.stack}</pre>
                        </details>
                      )}
                      {r.digest && <p className="mt-1 font-mono text-[11px] text-ink-3">Reference {r.digest}</p>}
                    </td>
                    <td className={`${tdCls} max-w-[220px] break-all text-ink-2`}>{r.path ?? "–"}</td>
                    <td className={tdCls}>{n(r.occurrences)}</td>
                    <td className={`${tdCls} whitespace-nowrap text-ink-2`}>{String(r.last_seen).slice(0, 16).replace("T", " ")}</td>
                    <td className={tdCls}>
                      {!r.resolved_at && <ActionForm action={resolveError} hidden={{ id: r.id }} submitLabel="Resolve" pendingLabel="Saving…" variant="secondary" label={`Resolve error ${r.id}`} />}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>
    </div>
  );
}
