import Link from "next/link";
import { Badge, Pager, tableCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { TableFilters } from "@/components/admin/TableFilters";
import { Crosshair, MapPin } from "@/components/icons";
import { EmptyState, StatusChip } from "@/components/ui";
import { formatAccuracy, formatProjectAddress } from "@/lib/address";
import { filterHref, filterParams, orderBy, parseFilters } from "@/lib/admin-filters";
import { query } from "@/lib/db";
import { STATUS_LABEL } from "@/lib/filters";
import { displayName } from "@/lib/format";
import { reraAddresses } from "@/lib/projects";
import { ASSESSED_SQL, LOC_STATUSES, UNPIN_FROM, UNPIN_SORTS, UNPIN_SPEC, unpinnedWhere } from "./filters";

const PER_PAGE = 50;
const KEEP = { tab: "unpinned" };

/**
 * "Unpinned projects" queue: projects with no coordinates (the MahaRERA-assessed ones first) and approximate pins
 * (accuracy coarser than 250 m). Each row opens the pin editor on the project's admin page.
 */
export async function UnpinnedQueue({ sp }: { sp: Record<string, string | string[] | undefined> }) {
  const f = parseFilters(sp, UNPIN_SPEC);
  const w = unpinnedWhere(f);
  const order = !f.sort || f.sort === "priority" ? UNPIN_SORTS.priority : orderBy(f, UNPIN_SORTS, "p.name");
  const [[counts], rows] = await Promise.all([
    query<{ total: number; unpinned: number; approx: number; assessed_unpinned: number }>(
      `SELECT COUNT(*) total, SUM(p.lat IS NULL) unpinned, SUM(p.lat IS NOT NULL) approx,
              SUM(p.lat IS NULL AND ${ASSESSED_SQL}) assessed_unpinned
         FROM ${UNPIN_FROM} WHERE ${w.sql}`,
      w.params,
    ),
    query<{
      id: number; name: string; slug: string; status: string; pincode: string | null; district: string | null; taluka: string | null; address: string | null;
      lat: string | null; acc: number | null; rera_ids: string | null; assessed: number;
    }>(
      `SELECT p.id, p.name, p.slug, p.derived_status status, p.pincode, di.name district, t.name taluka, p.address, p.lat, p.location_accuracy_m acc,
              (SELECT GROUP_CONCAT(r.rera_id SEPARATOR ', ') FROM rera_registrations r WHERE r.project_id = p.id) rera_ids, ${ASSESSED_SQL} assessed
         FROM ${UNPIN_FROM} WHERE ${w.sql} ORDER BY ${order} LIMIT ? OFFSET ?`,
      [...w.params, PER_PAGE, (f.page - 1) * PER_PAGE],
    ),
  ]);
  const addrs = await reraAddresses(rows.map((r) => Number(r.id)));
  const total = Number(counts?.total ?? 0);
  const pages = Math.ceil(total / PER_PAGE);

  return (
    <div className="space-y-4">
      <p className="text-sm text-ink-2">
        <span className="font-semibold tabular-nums text-ink">{Number(counts?.unpinned ?? 0).toLocaleString("en-IN")}</span> without a pin
        (<span className="tabular-nums">{Number(counts?.assessed_unpinned ?? 0).toLocaleString("en-IN")}</span> with a MahaRERA assessment, listed first) and{" "}
        <span className="font-semibold tabular-nums text-ink">{Number(counts?.approx ?? 0).toLocaleString("en-IN")}</span> approximate pins (±250 m or coarser) match.
      </p>
      <TableFilters
        label="Filter unpinned projects"
        keep={KEEP}
        values={filterParams(f)}
        resultLabel={`${total.toLocaleString("en-IN")} project${total === 1 ? "" : "s"} match`}
        fields={[
          { kind: "search", label: "Search", placeholder: "Project, RERA ID, area, pincode" },
          { kind: "select", name: "kind", label: "Location", allLabel: "Unpinned + approximate", options: [{ value: "unpinned", label: "No pin" }, { value: "approximate", label: "Approximate pin" }] },
          { kind: "select", name: "assessed", label: "MahaRERA assessment", allLabel: "Any", options: [{ value: "1", label: "Assessed" }, { value: "0", label: "Not assessed" }] },
          { kind: "select", name: "status", label: "Registry status", allLabel: "Any", options: LOC_STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] ?? s })) },
          { kind: "sort", options: [{ value: "priority", label: "Priority (assessed first)" }, { value: "name", label: "Project name" }, { value: "accuracy", label: "Accuracy" }] },
        ]}
      />
      {rows.length === 0 ? (
        <EmptyState icon={MapPin} title="Nothing to pin">Every project matching these filters has a precise pin.</EmptyState>
      ) : (
        <div role="group" aria-label="Unpinned projects" tabIndex={0} className="overflow-x-auto rounded-lg border border-line bg-surface">
          <table className={tableCls} data-unpinned-queue>
            <caption className="sr-only">Projects without a pin or with an approximate pin</caption>
            <thead>
              <tr>
                <th scope="col" className={thCls}>Project</th>
                <th scope="col" className={thCls}>Address</th>
                <th scope="col" className={thCls}>Location</th>
                <th scope="col" className={thCls}>Status</th>
                <th scope="col" className={thCls}><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className={tbodyCls}>
              {rows.map((r) => {
                const id = Number(r.id);
                const addr = formatProjectAddress({ rera: addrs.get(id), address: r.address, taluka: r.taluka, district: r.district, pincode: r.pincode });
                return (
                  <tr key={id} data-unpinned-row={id}>
                    <td className={`${tdCls} min-w-56`}>
                      <Link href={`/admin/projects/${id}#location`} className="font-medium text-ink underline decoration-accent/40 underline-offset-2 hover:decoration-accent">{displayName(r.name)}</Link>
                      <p className="mt-0.5 font-mono text-xs text-ink-3">{r.rera_ids ?? "No RERA ID"}</p>
                      {Number(r.assessed) === 1 && <span className="mt-1 inline-block"><Badge tone="accent">MahaRERA assessed</Badge></span>}
                    </td>
                    <td className={`${tdCls} min-w-56 max-w-80 text-ink-2`}><span className="line-clamp-2" title={addr ?? undefined}>{addr ?? "Unavailable"}</span></td>
                    <td className={`${tdCls} whitespace-nowrap`}>
                      {r.lat == null ? <Badge tone="indicative">No pin</Badge> : <Badge tone="info">Approximate {r.acc != null ? formatAccuracy(Number(r.acc)) : ""}</Badge>}
                    </td>
                    <td className={tdCls}><StatusChip status={r.status} /></td>
                    <td className={`${tdCls} text-right`}>
                      <Link href={`/admin/projects/${id}#location`} className="inline-flex min-h-11 items-center gap-1 whitespace-nowrap font-medium text-accent underline underline-offset-2">
                        <Crosshair size={16} aria-hidden />
                        Open pin editor<span className="sr-only"> for {displayName(r.name)}</span>
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Pager
        prev={f.page > 1 ? filterHref("/admin/locations", f, { page: f.page - 1 }, KEEP) : null}
        next={f.page < pages ? filterHref("/admin/locations", f, { page: f.page + 1 }, KEEP) : null}
      />
    </div>
  );
}
