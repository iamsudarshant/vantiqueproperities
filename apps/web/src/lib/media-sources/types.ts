/** Shared types for the media-source importer (docs/IMAGE_SOURCES.md). */

export const MEDIA_SOURCES = ["developer_site", "developer_youtube", "brochure_pdf", "wikimedia_commons", "openverse", "mapillary"] as const;
export type MediaSource = (typeof MEDIA_SOURCES)[number];

export const SOURCE_LABEL: Record<MediaSource, string> = {
  developer_site: "Developer website",
  developer_youtube: "Developer YouTube thumbnail",
  brochure_pdf: "Brochure PDF",
  wikimedia_commons: "Wikimedia Commons",
  openverse: "Openverse",
  mapillary: "Mapillary",
};

export type ProposedRights = "official_builder" | "cc_licence" | "public_domain";
export type CandidateStatus = "pending" | "approved" | "rejected" | "duplicate" | "skipped" | "failed";
export type AssetTypeHint = "elevation" | "amenity" | "floor_plan" | "layout_plan" | "site_photo" | "location_map" | "other";

/** The owner's standing attestation (2026-11-17), recorded on every directly-published developer-site image. */
export const OWNER_PHOTO_ATTESTATION =
  "Owner states written permission is held from the developer to display these project images (owner instruction 2026-11-17).";

export type DevPage = { url: string; siteId: number; siteLabel: string; siteHost: string };
export type ProjectCtx = {
  id: number;
  name: string;
  developerId: number | null;
  lat: number | null;
  lng: number | null;
  locationStatus: string;
  pages: DevPage[];
  /** Approved OSM pins: element ref + matcher score. */
  osm: { ref: string; type: "node" | "way" | "relation"; id: number; score: number }[];
  /** Wikidata items tied to the project by an approved location candidate (source_ref / evidence). */
  wikidata: { qid: string; basis: string; score: number }[];
  brochures: { mediaId: number; storageKey: string; rights: string }[];
  publicImages: number;
};

/** One image found by a source, before download. */
export type Draft = {
  projectId: number;
  source: MediaSource;
  matchBasis: string;
  matchRef: string | null;
  matchConfidence: number | null;
  imageUrl: string;
  /** Alternative URLs tried in order if imageUrl fails (e.g. hqdefault after maxresdefault). */
  fallbackUrls?: string[];
  pageUrl: string | null;
  title: string | null;
  assetType: AssetTypeHint;
  licence: string | null;
  licenceUrl: string | null;
  author: string | null;
  attribution: string;
  rightsHolder: string;
  sourceName: string;
  proposedRights: ProposedRights;
  /** Developer's own site with owner-attested permission: published without a review step. */
  publishDirect: boolean;
  developerId: number | null;
  siteId?: number | null;
  /** Bytes already in hand (brochure-extracted images). */
  bytes?: Buffer;
};

/** A candidate refused before download (licence, robots, policy), reported in the dry run and stored as 'skipped'. */
export type Refusal = { projectId: number; source: MediaSource; imageUrl: string | null; pageUrl: string | null; reason: string; matchBasis: string; matchRef: string | null };

export type SourceOutcome = {
  source: MediaSource;
  status: "hit" | "none" | "not_applicable" | "skipped" | "error";
  note: string;
  drafts: Draft[];
  refused: Refusal[];
  requests?: number;
};
