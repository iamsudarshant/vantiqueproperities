import { requireRole } from "@/lib/authz";
import { PageHeader, Pager } from "@/components/admin/Page";
import { Stat, StatGrid } from "@/components/admin/Stat";
import { JobPanel } from "@/components/admin/JobPanel";
import { TableFilters } from "@/components/admin/TableFilters";
import { CheckCircle, CircleDashed, MapPin, ShieldCheck, XCircle } from "@/components/icons";
import { hasRole } from "@/lib/auth";
import { filterHref, filterParams, hasActiveFilters, orderBy, parseFilters } from "@/lib/admin-filters";
import { query } from "@/lib/db";
import { displayName } from "@/lib/format";
import { STATUS_LABEL } from "@/lib/filters";
import Link from "next/link";
import { pinEditorData } from "@/lib/pin-editor";
import { candidateWhere, LOC_FROM, LOC_SORTS, LOC_SPEC, LOC_STATUSES } from "./filters";
import { LocationReview, type CandidateRow } from "./LocationReview";
import { UnpinnedQueue } from "./Unpinned";

const TABS = [
  { key: "candidates", label: "Candidate pins", href: "/admin/locations" },
  { key: "unpinned", label: "Unpinned projects", href: "/admin/locations?tab=unpinned" },
] as const;

function Tabs({ active }: { active: string }) {
  return (
    <nav aria-label="Location review sections">
      <ul className="flex flex-wrap gap-1 border-b border-line">
        {TABS.map((t) => {
          const on = t.key === active;
          return (
            <li key={t.key}>
              <Link
                href={t.href}
                aria-current={on ? "page" : undefined}
                className={`tap -mb-px inline-flex min-h-11 items-center border-b-2 px-3 text-sm font-medium ${on ? "border-accent text-ink" : "border-transparent text-ink-2 hover:border-line-strong hover:text-ink"}`}
              >
                {t.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export const dynamic = "force-dynamic";

const PER_PAGE = 100;

export default async function LocationsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireRole("editor");
  const sp = await searchParams;
  if (sp.tab === "unpinned") {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Location review"
          description="Projects without a pin (MahaRERA-assessed projects first) and approximate pins to refine. Open a project to place its pin on the map."
        />
        <Tabs active="unpinned" />
        <UnpinnedQueue sp={sp} />
      </div>
    );
  }
  const f = parseFilters(sp, LOC_SPEC);
  const w = candidateWhere(f);
  const wAll = candidateWhere(f, { approveAll: true });

  const [[counts], [{ n: total }], [{ n: approvable }]] = await Promise.all([
    query<{ pending: number; approved: number; rejected: number; high: number; located: number }>(
      `SELECT SUM(status='pending') pending, SUM(status='approved') approved, SUM(status='rejected') rejected,
              (SELECT COUNT(*) FROM location_candidates c WHERE c.status='pending' AND c.score >= 0.85
                 AND (SELECT COUNT(*) FROM location_candidates c2 WHERE c2.project_id = c.project_id AND c2.status='pending') = 1) high,
              (SELECT COUNT(*) FROM projects WHERE location_status <> 'pending') located
         FROM location_candidates`,
    ),
    query<{ n: number }>(`SELECT COUNT(*) n FROM ${LOC_FROM} WHERE ${w.sql}`, w.params),
    query<{ n: number }>(`SELECT COUNT(*) n FROM ${LOC_FROM} WHERE ${wAll.sql}`, wAll.params),
  ]);
  const raw = await query<{
    id: number; project_id: number; name: string; slug: string; rera_ids: string | null; district: string | null; taluka: string | null;
    pincode: string | null; status: string; lat: string; lng: string; score: string; source_ref: string | null; evidence_json: string | null;
    plat: string | null; plng: string | null; location_status: string;
  }>(
    `SELECT c.id, c.project_id, p.name, p.slug, p.derived_status status, di.name district, t.name taluka, p.pincode, c.lat, c.lng, c.score,
            p.lat plat, p.lng plng, p.location_status,
            c.source_ref, c.evidence_json,
            (SELECT GROUP_CONCAT(r.rera_id SEPARATOR ', ') FROM rera_registrations r WHERE r.project_id = p.id) rera_ids
       FROM ${LOC_FROM}
      WHERE ${w.sql}
      ORDER BY ${orderBy(f, LOC_SORTS, "c.id")} LIMIT ? OFFSET ?`,
    [...w.params, PER_PAGE, (f.page - 1) * PER_PAGE],
  );
  const rows: CandidateRow[] = raw.map((r) => {
    const ev = r.evidence_json ? JSON.parse(r.evidence_json) : {};
    return {
      id: Number(r.id), projectId: Number(r.project_id), projectName: displayName(r.name), projectSlug: r.slug, reraIds: r.rera_ids ?? "",
      district: r.district, taluka: r.taluka, pincode: r.pincode, status: r.status, lat: Number(r.lat), lng: Number(r.lng),
      score: Number(r.score), sourceRef: r.source_ref, osmName: ev.osmName ?? "", postcodeMatch: ev.postcodeMatch ?? null,
      candidatesForKey: ev.candidatesForKey ?? 0,
      saved: r.plat != null && r.plng != null ? { lat: Number(r.plat), lng: Number(r.plng) } : null,
      locationStatus: r.location_status,
    };
  });
  // Pin editor data (developer badge, MahaRERA address, default evidence) for the candidates on this page.
  const pinData = await pinEditorData(rows.map((r) => ({ id: r.projectId, name: r.projectName, pincode: r.pincode })), user);
  const pins = Object.fromEntries([...pinData.entries()]);
  const matching = Number(total);
  const pages = Math.ceil(matching / PER_PAGE);
  const filter = filterParams(f);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Location review"
        description="Candidate pins from OpenStreetMap name matches. Nothing reaches the public map until approved; approved pins show as “location indicative”. To place a verified pin, click the map next to the list (or open the project) and confirm the save."
      />
      <Tabs active="candidates" />

      <StatGrid cols={5}>
        <Stat label="Pending" value={Number(counts?.pending ?? 0)} icon={CircleDashed} tone="indicative" />
        <Stat label="High confidence" value={Number(counts?.high ?? 0)} hint="Score ≥ 0.85, one candidate" icon={ShieldCheck} tone="accent" />
        <Stat label="Approved" value={Number(counts?.approved ?? 0)} icon={CheckCircle} tone="verified" />
        <Stat label="Rejected" value={Number(counts?.rejected ?? 0)} icon={XCircle} />
        <Stat label="Projects on map" value={Number(counts?.located ?? 0)} icon={MapPin} />
      </StatGrid>

      <TableFilters
        label="Filter candidates"
        values={filter}
        resultLabel={`${matching.toLocaleString("en-IN")} pending candidate${matching === 1 ? "" : "s"} match`}
        fields={[
          { kind: "search", label: "Search", placeholder: "Project, RERA ID, area, pincode" },
          { kind: "range", label: "Score (0–1)", min: 0, max: 1, step: 0.05 },
          { kind: "select", name: "active", label: "Registry scope", allLabel: "Ongoing + extended only", options: [{ value: "0", label: "All statuses" }] },
          { kind: "select", name: "status", label: "Registry status", allLabel: "Any", options: LOC_STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] ?? s })) },
          { kind: "dates", label: "Candidate added" },
          { kind: "sort", options: [{ value: "score", label: "Score" }, { value: "name", label: "Project name" }, { value: "created", label: "Added" }] },
        ]}
      />

      <LocationReview
        rows={rows}
        isAdmin={hasRole(user, "admin")}
        pins={pins}
        highCount={Number(counts?.high ?? 0)}
        filtered={hasActiveFilters(f)}
        bulk={{ total: matching, approvable: Number(approvable), filter }}
      />
      <Pager prev={f.page > 1 ? filterHref("/admin/locations", f, { page: f.page - 1 }) : null} next={f.page < pages ? filterHref("/admin/locations", f, { page: f.page + 1 }) : null} />

      <JobPanel
        kinds={["geoverify.all"]}
        user={user}
        title="Geo-verify"
        description="Runs geoverify:sites (official developer pages, robots.txt honoured), geoverify:run (cross-source scoring into this queue) and locations:auto-approve (score ≥ 0.70, single candidate, pending locations only) in the background."
      />
    </div>
  );
}
