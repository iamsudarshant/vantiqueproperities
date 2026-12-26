import "server-only";
import type { RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";
import { decodeImage } from "../assets/decode";
import { skipAfterDownload } from "../assets/images";
import { dhash, findNearDuplicate } from "../assets/phash";
import { ensurePrimary } from "../assets/run-images";
import { audit } from "../assets/store";
import type { FetcherDeps } from "../enrich/fetcher";
import { SourceClient } from "./client";
import { knownUrls, loadProjects, selectProjects } from "./context";
import { osmImageTags } from "./osm-tags";
import { brochurePdf, developerSite, developerYoutube, mapillary, openverse, wikimediaCommons, type SourceEnv } from "./sources";
import { finishRun, recordCandidate, recordRefusal, startRun, storeDraft } from "./store";
import { MEDIA_SOURCES, type Draft, type MediaSource, type SourceOutcome } from "./types";

/**
 * The media-source importer (docs/IMAGE_SOURCES.md). Dry run by default: discovers candidates (HTML pages and
 * licence pages are fetched politely, image bytes are NOT downloaded) and writes NOTHING to the database.
 * With apply: downloads each new candidate, checks type / size, de-duplicates (SHA-256 globally, perceptual hash
 * against every image already linked to the project), stores it and records the candidate row.
 */

export type RunOptions = {
  apply: boolean;
  projectIds?: number[];
  limit: number;
  sources: MediaSource[];
  maxPerProject: number;
  actorId?: number | null;
  log?: (m: string) => void;
};

export type ProjectReport = {
  projectId: number;
  name: string;
  publicImagesBefore: number;
  sources: { source: MediaSource; status: SourceOutcome["status"]; note: string; candidates: number; newCandidates: number; refused: number }[];
  drafts: Pick<Draft, "source" | "imageUrl" | "pageUrl" | "matchBasis" | "matchRef" | "licence" | "attribution" | "proposedRights" | "publishDirect" | "assetType">[];
  refused: { source: MediaSource; imageUrl: string | null; reason: string }[];
  applied?: { stored: number; published: number; queued: number; duplicates: number; failed: number; skipped: number; primarySet: boolean };
};

export type RunReport = {
  apply: boolean;
  startedAt: string;
  finishedAt: string;
  requests: number;
  projects: ProjectReport[];
  perSource: Record<string, { projectsChecked: number; applicable: number; withCandidates: number; withNewCandidates: number; candidates: number; newCandidates: number; refused: number }>;
  runId: number | null;
};

const SOURCE_FNS: Record<MediaSource, (p: Parameters<typeof developerSite>[0], env: SourceEnv, apply: boolean) => Promise<SourceOutcome>> = {
  developer_site: (p, env) => developerSite(p, env),
  developer_youtube: (p, env) => developerYoutube(p, env),
  brochure_pdf: (p, env, apply) => brochurePdf(p, env, { extract: apply }),
  wikimedia_commons: (p, env) => wikimediaCommons(p, env),
  openverse: (p, env) => openverse(p, env),
  mapillary: (p, env) => mapillary(p, env),
};

async function projectAssets(projectId: number) {
  const [rows] = await pool().query<RowDataPacket[]>(
    "SELECT m.id, m.phash, m.rights FROM project_media pm JOIN media_assets m ON m.id = pm.media_id WHERE pm.project_id = ? AND m.phash IS NOT NULL",
    [projectId],
  );
  return rows.map((r) => ({ id: Number(r.id), phash: r.phash as string | null, rights: String(r.rights) }));
}

async function download(client: SourceClient, d: Draft) {
  if (d.bytes) return { ok: true as const, body: d.bytes, finalUrl: d.imageUrl };
  let last = "no URL";
  for (const url of [d.imageUrl, ...(d.fallbackUrls ?? [])]) {
    if (!url) continue;
    const r = d.source === "developer_youtube" || /^https:\/\/upload\.wikimedia\.org\//.test(url) ? await client.getPlatformImage(url) : await client.assets.getImage(url);
    if (r.ok) return { ok: true as const, body: r.body, finalUrl: r.finalUrl };
    last = r.reason;
    // robots.txt or policy refusal: recorded as 'skipped' (not 'failed') and not retried with the fallback URL.
    if ("robots" in r && r.robots) return { ok: false as const, reason: r.reason, robots: true };
    if ("policy" in r && r.policy) return { ok: false as const, reason: r.reason, robots: true };
  }
  return { ok: false as const, reason: last };
}

export async function runMediaSources(opts: RunOptions, deps: FetcherDeps = {}): Promise<RunReport> {
  const log = opts.log ?? (() => {});
  const startedAt = new Date().toISOString();
  const sources = opts.sources.length ? opts.sources : [...MEDIA_SOURCES];
  const ids = opts.projectIds?.length ? opts.projectIds : await selectProjects(sources, opts.limit);
  const projects = await loadProjects(ids.slice(0, Math.max(opts.limit, opts.projectIds?.length ?? 0)));
  const client = new SourceClient(deps);
  const needOsm = sources.includes("wikimedia_commons") || sources.includes("developer_youtube");
  const osm = needOsm ? osmImageTags(projects.flatMap((p) => p.osm.map((o) => ({ type: o.type, id: o.id }))), log) : { tags: new Map() };
  const env: SourceEnv = {
    client, osmTags: osm.tags, pageCache: new Map(), maxPerProject: opts.maxPerProject, mapillaryToken: process.env.MAPILLARY_TOKEN?.trim() || null,
  };
  const known = await knownUrls(projects.map((p) => p.id));
  const runId = opts.apply ? await startRun({ projectIds: projects.map((p) => p.id), sources, maxPerProject: opts.maxPerProject }, opts.actorId ?? null) : null;

  const perSource: RunReport["perSource"] = {};
  for (const s of sources) perSource[s] = { projectsChecked: 0, applicable: 0, withCandidates: 0, withNewCandidates: 0, candidates: 0, newCandidates: 0, refused: 0 };
  const reports: ProjectReport[] = [];

  for (const p of projects) {
    log(`#${p.id} ${p.name}`);
    const rep: ProjectReport = { projectId: p.id, name: p.name, publicImagesBefore: p.publicImages, sources: [], drafts: [], refused: [] };
    const fresh: Draft[] = [];
    for (const s of sources) {
      let o: SourceOutcome;
      try {
        o = await SOURCE_FNS[s](p, env, opts.apply);
      } catch (e) {
        o = { source: s, status: "error", note: e instanceof Error ? e.message : String(e), drafts: [], refused: [] };
      }
      const isNew = (d: Draft) => !known.stored.has(d.imageUrl) && !known.candidates.has(`${p.id} ${d.imageUrl}`) && !fresh.some((f) => f.imageUrl === d.imageUrl);
      // robots.txt of each image's host is checked already in the dry run (one robots.txt per host, cached), so the
      // reported hit rate only counts images we would actually be allowed to download.
      const newOnes: Draft[] = [];
      for (const d of o.drafts.filter(isNew)) {
        if (!d.bytes) {
          const v = await client.assets.allowed(d.imageUrl).catch((e: unknown) => ({ ok: false, note: e instanceof Error ? e.message : String(e) }));
          if (!v.ok) {
            o.refused.push({ projectId: p.id, source: s, imageUrl: d.imageUrl, pageUrl: d.pageUrl, reason: `image disallowed by robots.txt (${v.note})`, matchBasis: d.matchBasis, matchRef: d.matchRef });
            continue;
          }
        }
        newOnes.push(d);
      }
      fresh.push(...newOnes);
      if (o.status === "hit" && !newOnes.length) {
        const blocked = o.refused.filter((r) => r.reason.startsWith("image disallowed by robots.txt")).length;
        o.status = blocked ? "skipped" : "none";
        o.note = blocked ? `all new images disallowed by robots.txt of the image host (${blocked})` : "every image found is already stored or queued";
      } else if (o.status === "hit") o.note = `${newOnes.length} new candidate(s)`;
      const ps = perSource[s];
      ps.projectsChecked++;
      if (o.status !== "not_applicable") ps.applicable++;
      if (o.drafts.length) ps.withCandidates++;
      if (newOnes.length) ps.withNewCandidates++;
      ps.candidates += o.drafts.length;
      ps.newCandidates += newOnes.length;
      ps.refused += o.refused.length;
      rep.sources.push({ source: s, status: o.status, note: o.note, candidates: o.drafts.length, newCandidates: newOnes.length, refused: o.refused.length });
      rep.refused.push(...o.refused.map((r) => ({ source: r.source, imageUrl: r.imageUrl, reason: r.reason })));
      log(`   ${s.padEnd(18)} ${o.status.padEnd(14)} ${o.drafts.length} found, ${newOnes.length} new${o.refused.length ? `, ${o.refused.length} refused` : ""} · ${o.note}`);
      if (runId != null) for (const r of o.refused) await recordRefusal(r, runId);
    }
    rep.drafts = fresh.map((d) => ({
      source: d.source, imageUrl: d.imageUrl, pageUrl: d.pageUrl, matchBasis: d.matchBasis, matchRef: d.matchRef, licence: d.licence, attribution: d.attribution,
      proposedRights: d.proposedRights, publishDirect: d.publishDirect, assetType: d.assetType,
    }));

    if (runId != null) {
      const a = { stored: 0, published: 0, queued: 0, duplicates: 0, failed: 0, skipped: 0, primarySet: false };
      const knownAssets = await projectAssets(p.id);
      const applyDraft = async (d: Draft) => {
        const got = await download(client, d);
        if (!got.ok) {
          const refusedByPolicy = "robots" in got && got.robots === true;
          if (refusedByPolicy) a.skipped++;
          else a.failed++;
          await recordCandidate(d, { status: refusedByPolicy ? "skipped" : "failed", reason: got.reason }, runId);
          return;
        }
        const dec = await decodeImage(got.body);
        if (!dec.ok || dec.image.sourceFormat === "svg") {
          a.skipped++;
          await recordCandidate(d, { status: "skipped", reason: dec.ok ? "SVG graphics are not project photos" : dec.reason }, runId);
          return;
        }
        const small = skipAfterDownload(dec.image.width, dec.image.height);
        if (small) {
          a.skipped++;
          await recordCandidate(d, { status: "skipped", reason: small.reason, width: dec.image.width, height: dec.image.height }, runId);
          return;
        }
        const hash = await dhash(dec.image.body);
        const dup = findNearDuplicate(hash, knownAssets);
        if (dup) {
          a.duplicates++;
          await recordCandidate(d, { status: "duplicate", reason: `same picture as asset #${dup.id} (${dup.rights}, distance ${dup.distance})`, duplicateOf: dup.id, phash: hash }, runId);
          return;
        }
        const st = await storeDraft({ ...d, imageUrl: got.finalUrl || d.imageUrl }, dec.image, hash);
        knownAssets.push({ id: st.mediaId, phash: hash, rights: d.proposedRights === "official_builder" ? "official_builder" : "link_only" });
        if (st.created) a.stored++;
        if (st.published) a.published++;
        else if (st.created && !d.publishDirect) a.queued++;
        await recordCandidate(
          d,
          {
            status: st.published ? "approved" : st.created ? "pending" : "duplicate",
            reason: st.published ? "developer website: owner-attested permission, published" : st.created ? null : "identical file already stored",
            mediaId: st.mediaId, width: dec.image.width, height: dec.image.height, phash: hash, reviewNote: st.published ? "auto: owner attestation 2026-11-17" : null,
          },
          runId,
        );
      };
      for (const d of fresh) {
        try {
          await applyDraft(d);
        } catch (e) {
          a.failed++;
          const reason = e instanceof Error ? e.message : String(e);
          log(`   ! ${d.imageUrl}: ${reason}`);
          await recordCandidate(d, { status: "failed", reason }, runId).catch(() => {});
        }
      }
      if (a.published) a.primarySet = (await ensurePrimary(p.id)) != null;
      rep.applied = a;
      log(`   applied: stored ${a.stored}, published ${a.published}, queued ${a.queued}, duplicates ${a.duplicates}, skipped ${a.skipped}, failed ${a.failed}`);
    }
    reports.push(rep);
  }

  const report: RunReport = { apply: opts.apply, startedAt, finishedAt: new Date().toISOString(), requests: client.requests, projects: reports, perSource, runId };
  if (runId != null) {
    const totals = reports.reduce(
      (t, r) => {
        for (const k of ["stored", "published", "queued", "duplicates", "failed", "skipped"] as const) t[k] += r.applied?.[k] ?? 0;
        return t;
      },
      { stored: 0, published: 0, queued: 0, duplicates: 0, failed: 0, skipped: 0 },
    );
    await finishRun(runId, { perSource, totals, requests: client.requests, projects: reports.length });
    await audit(opts.actorId ?? null, "media_sources.run", "media_source_run", String(runId), { totals, sources, projects: reports.length });
  }
  return report;
}
