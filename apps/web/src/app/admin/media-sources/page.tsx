import Link from "next/link";
import { Badge, PageHeader, Pager, SectionCard, SegmentLinks, capitalize, type BadgeTone } from "@/components/admin/Page";
import { Stat, StatGrid } from "@/components/admin/Stat";
import { ArrowSquareOut, ImageSquare, Images, ListChecks, Star } from "@/components/icons";
import { EmptyState } from "@/components/ui";
import { requireRole } from "@/lib/authz";
import { displayName } from "@/lib/format";
import {
  CANDIDATE_STATUSES, candidateCounts, listCandidates, parseCandidateFilter, queueReady, recentRuns, type CandidateFilter, type CandidateRow,
} from "@/lib/media-sources/admin";
import { MEDIA_SOURCES, OWNER_PHOTO_ATTESTATION, SOURCE_LABEL } from "@/lib/media-sources/types";
import { ApproveCandidateForm, CandidateActions } from "./CandidateForms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Media sources" };

const PAGE_SIZE = 30;
const PATH = "/admin/media-sources";

const STATUS: Record<string, { tone: BadgeTone; label: string }> = {
  pending: { tone: "indicative", label: "Pending review" },
  approved: { tone: "verified", label: "Approved" },
  rejected: { tone: "neutral", label: "Rejected" },
  duplicate: { tone: "neutral", label: "Duplicate" },
  skipped: { tone: "neutral", label: "Skipped" },
  failed: { tone: "danger", label: "Failed" },
};
const RIGHTS: Record<string, string> = { official_builder: "Developer (official)", cc_licence: "Creative Commons", public_domain: "Public domain" };

function href(f: CandidateFilter, o: Partial<Record<"status" | "source" | "page" | "project", string | number | null>>) {
  const q = new URLSearchParams();
  const status = o.status !== undefined ? o.status : f.status;
  const source = o.source !== undefined ? o.source : f.source;
  const project = o.project !== undefined ? o.project : f.project;
  const page = o.page !== undefined ? o.page : 1;
  if (status && status !== "pending") q.set("status", String(status));
  if (source && source !== "all") q.set("source", String(source));
  if (project) q.set("project", String(project));
  if (page && Number(page) > 1) q.set("page", String(page));
  const s = q.toString();
  return s ? `${PATH}?${s}` : PATH;
}

function defaultNote(c: CandidateRow): string {
  if (c.proposedRights === "official_builder") return OWNER_PHOTO_ATTESTATION;
  return `Licence ${c.licence ?? "?"} checked on the source page${c.author ? `; author ${c.author}` : ""}. Attribution shown with the image.`.slice(0, 500);
}

function CandidateCard({ c }: { c: CandidateRow }) {
  const st = STATUS[c.status] ?? { tone: "neutral" as const, label: capitalize(c.status) };
  const alt = `${SOURCE_LABEL[c.source]} candidate #${c.id} for ${displayName(c.projectName)}`;
  return (
    <li className="flex flex-col overflow-hidden rounded-lg border border-line bg-surface">
      <div className="relative flex aspect-[4/3] items-center justify-center bg-surface-3">
        {c.previewUrl ? (
          // Admin-only preview of a not-yet-public file; next/image is not used for unreviewed assets.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={c.previewUrl} alt={alt} loading="lazy" className="h-full w-full object-cover" />
        ) : (
          <span className="flex flex-col items-center gap-1 px-4 text-center text-xs text-ink-3">
            <ImageSquare size={24} aria-hidden />
            Not downloaded
          </span>
        )}
        {c.isPrimary && (
          <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-navy px-2 py-0.5 text-xs font-semibold text-on-accent">
            <Star size={14} weight="fill" aria-hidden />Cover
          </span>
        )}
      </div>
      <div className="flex flex-1 flex-col gap-3 p-3">
        <div className="space-y-1.5">
          <p className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-semibold text-ink">#{c.id} {SOURCE_LABEL[c.source]}</span>
            <Badge tone={st.tone}>{st.label}</Badge>
          </p>
          <p className="flex flex-wrap gap-1.5">
            <Badge tone={c.proposedRights === "official_builder" ? "accent" : "info"}>{RIGHTS[c.proposedRights] ?? c.proposedRights}{c.licence ? `: ${c.licence}` : ""}</Badge>
            {c.mediaId && <Badge tone={c.isPublic ? "verified" : "neutral"}>{c.isPublic ? "Public" : "Not public"}</Badge>}
          </p>
          <p className="wrap-anywhere text-xs text-ink-2">
            <span className="font-medium">Project:</span>{" "}
            <Link href={`/admin/projects/${c.projectId}`} className="text-accent underline">{displayName(c.projectName)}</Link>
            {" · "}
            <Link href={href({ status: "all", source: "all", project: null, page: 1, size: PAGE_SIZE }, { status: "all", project: c.projectId })} className="text-accent underline">all candidates</Link>
          </p>
          <p className="wrap-anywhere text-xs text-ink-2">
            <span className="font-medium">Matched by:</span> {c.matchBasis.replace(/_/g, " ")}
            {c.matchConfidence != null ? ` (${Math.round(c.matchConfidence * 100)}%)` : ""}
            {c.matchRef && /^https?:/.test(c.matchRef) ? (
              <> · <a href={c.matchRef.split(" ")[0]} target="_blank" rel="noopener noreferrer nofollow" className="text-accent underline">evidence</a></>
            ) : c.matchRef ? ` · ${c.matchRef}` : null}
          </p>
          {c.attribution && <p className="wrap-anywhere text-xs text-ink-2"><span className="font-medium">Credit:</span> {c.attribution}</p>}
          <p className="text-xs text-ink-2 tabular-nums">{c.width && c.height ? `${c.width}×${c.height} px` : "Size unknown"} · found {c.createdAt} UTC</p>
          {c.statusReason && <p className="wrap-anywhere text-xs text-ink-3">{c.statusReason}</p>}
          <p className="flex flex-wrap gap-x-3 text-xs">
            <a href={c.imageUrl.split("#")[0]} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-accent underline">Original<ArrowSquareOut size={14} aria-hidden /></a>
            {c.pageUrl && <a href={c.pageUrl} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-accent underline">Source page<ArrowSquareOut size={14} aria-hidden /></a>}
            {c.licenceUrl && <a href={c.licenceUrl} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-accent underline">Licence<ArrowSquareOut size={14} aria-hidden /></a>}
          </p>
          {c.reviewedAt && <p className="wrap-anywhere text-xs text-ink-3">Reviewed {c.reviewer ? `by ${c.reviewer} ` : ""}on {c.reviewedAt} UTC{c.reviewNote ? `: ${c.reviewNote}` : ""}</p>}
        </div>
        <div className="mt-auto space-y-3 border-t border-line pt-3">
          {c.mediaId && (c.status === "pending" || c.status === "rejected") && (
            <ApproveCandidateForm candidateId={c.id} defaultNote={defaultNote(c)} what={c.proposedRights === "official_builder" ? "the developer's image" : "this open-licence image"} />
          )}
          <CandidateActions candidateId={c.id} status={c.status} canCover={c.status === "approved" && !!c.mediaId && !c.isPrimary} />
        </div>
      </div>
    </li>
  );
}

export default async function MediaSourcesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireRole("editor");
  const f = parseCandidateFilter(await searchParams, PAGE_SIZE);
  const header = (
    <PageHeader
      title="Media sources"
      description="Project images found by the media-source importer: developer websites, YouTube thumbnails of videos the developer embeds, brochure PDFs, and Wikimedia Commons photos of the matched building. Open-licence images stay hidden until approved here; the credit line and licence are shown with every public image. Listing portals and Google are never used."
    />
  );
  if (!(await queueReady())) {
    return (
      <div className="space-y-6">
        {header}
        <EmptyState icon={Images} title="Not set up yet">
          Apply migration 037 (npm run db:migrate after a backup), then run the importer: npx tsx --conditions=react-server --env-file=.env.local scripts/images/import.ts --apply. See docs/IMAGE_SOURCES.md.
        </EmptyState>
      </div>
    );
  }
  const [counts, list, runs] = await Promise.all([candidateCounts(), listCandidates(f), recentRuns(6)]);
  const pages = Math.ceil(list.total / PAGE_SIZE);
  return (
    <div className="space-y-6">
      {header}
      <StatGrid cols={4}>
        <Stat label="Pending review" value={counts.byStatus.pending ?? 0} tone="indicative" icon={ListChecks} />
        <Stat label="Approved" value={counts.byStatus.approved ?? 0} hint="Includes developer-website images published with the owner's attestation" />
        <Stat label="Duplicates" value={counts.byStatus.duplicate ?? 0} hint="Same picture as an image the project already has" />
        <Stat label="Skipped / failed" value={(counts.byStatus.skipped ?? 0) + (counts.byStatus.failed ?? 0)} hint="Licence, robots.txt, size or download problems" />
      </StatGrid>

      <SectionCard title="Review" description="Open the source page before approving: the image must show this project and its licence must allow republishing. Set one cover per project.">
        <div className="flex flex-col gap-3">
          <SegmentLinks
            label="Status"
            items={[...CANDIDATE_STATUSES, "all" as const].map((s) => ({ href: href(f, { status: s }), label: s === "all" ? "All" : STATUS[s].label, active: s === f.status, count: counts.byStatus[s] ?? 0 }))}
          />
          <SegmentLinks
            label="Source"
            items={[{ key: "all" as const, label: "All sources" }, ...MEDIA_SOURCES.map((s) => ({ key: s, label: SOURCE_LABEL[s] }))].map((s) => ({
              href: href(f, { source: s.key }), label: s.label, active: f.source === s.key,
              count: s.key === "all" ? undefined : Object.values(counts.bySource[s.key] ?? {}).reduce((a, b) => a + b, 0),
            }))}
          />
          {f.project && <p className="text-sm text-ink-2">Showing project #{f.project} only · <Link href={href(f, { project: null })} className="text-accent underline">show all projects</Link></p>}
        </div>
        {list.rows.length === 0 ? (
          <EmptyState icon={Images} title={f.status === "pending" ? "Nothing to review" : "No candidates match"}>
            {f.status === "pending" ? "Run the importer with --apply to queue new images (docs/IMAGE_SOURCES.md)." : "Try another status or source."}
          </EmptyState>
        ) : (
          <>
            <p className="text-sm text-ink-2 tabular-nums">{list.total.toLocaleString("en-IN")} candidate(s)</p>
            <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{list.rows.map((c) => <CandidateCard key={c.id} c={c} />)}</ul>
            <Pager prev={f.page > 1 ? href(f, { page: f.page - 1 }) : null} next={f.page < pages ? href(f, { page: f.page + 1 }) : null} />
          </>
        )}
      </SectionCard>

      <SectionCard title="Recent runs" description="Each --apply run of scripts/images/import.ts. Dry runs write nothing and are not listed.">
        {runs.length === 0 ? (
          <p className="text-sm text-ink-2">No runs yet.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {runs.map((r) => {
              const t = (r.summary?.totals ?? {}) as Record<string, number>;
              return (
                <li key={r.id} className="wrap-anywhere text-ink-2 tabular-nums">
                  <span className="font-semibold text-ink">Run #{r.id}</span> · {r.startedAt} UTC{r.finishedAt ? "" : " (did not finish)"} · {Number(r.summary?.projects ?? 0)} project(s) ·
                  stored {t.stored ?? 0}, published {t.published ?? 0}, queued {t.queued ?? 0}, duplicates {t.duplicates ?? 0}, skipped {t.skipped ?? 0}, failed {t.failed ?? 0}
                </li>
              );
            })}
          </ul>
        )}
      </SectionCard>
    </div>
  );
}
