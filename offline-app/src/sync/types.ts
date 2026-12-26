/** Shared types for the sync layer (docs/OFFLINE_SYNC_API.md). Type-only module. */
import type { ConfigFields, ContactFields, LeadFields } from "../core/domain.ts";

/** A record id: a server number, or "op:<opId>" for a record created by an op that is not confirmed yet. */
export type Ref = number | string;

export type OpType =
  | "config.add" | "config.update" | "config.delete"
  | "project.possession" | "project.location"
  | "contact.add" | "contact.update" | "contact.delete"
  | "lead.create" | "lead.contact" | "followup.add";

/** Local-only item type: a photo/video/document upload, sent with the chunked /uploads protocol (not /sync). */
export type ItemType = OpType | "media.upload";

/** What /api/offline/sync receives. */
export type Op = { opId: string; type: OpType; at: string; data: Record<string, unknown> };

export type UploadState = {
  fileName: string;
  size: number;
  mime: string;
  /** Server upload session id from `op=start` (null until started). */
  uploadId: string | number | null;
  /** Bytes the server has acknowledged. */
  received: number;
  chunkBytes: number | null;
};

/**
 * One queued change in IndexedDB.
 * - pending: waiting to be sent (also while it is being sent);
 * - failed: the server refused it for good (retry:false); shown under "Sync problems" with Retry / Discard;
 * - done: confirmed by the server (serverId set); kept until the next successful pull has the server's copy.
 */
export type QueueItem = {
  opId: string;
  seq: number;
  type: ItemType;
  at: string;
  data: Record<string, unknown>;
  status: "pending" | "failed" | "done";
  error: string | null;
  serverId: number | null;
  /** Server user who made the change; only that user's token sends it. */
  userId: number | null;
  /** Project the change belongs to (null for lead ops without a project). */
  projectId: number | null;
  tries: number;
  upload?: UploadState;
};

export type NewItem = Pick<QueueItem, "opId" | "type" | "at" | "data" | "userId" | "projectId"> & { upload?: UploadState };

export type SyncResult = { opId: string; ok: true; id?: number | null } | { opId: string; ok: false; error?: string; retry?: boolean };

/* ---------- staff block (contract: ProjectBundle.staff) ---------- */

export type StaffConfig = ConfigFields & { id: Ref; label: string; pending?: boolean; problem?: boolean };
export type StaffContact = ContactFields & { id: Ref; pending?: boolean; problem?: boolean };
export type StaffMedia = {
  id: Ref; kind: string; role: string; title: string | null; url: string | null; posterUrl: string | null; isCover: boolean;
  status: string; pending?: boolean; problem?: boolean; localOpId?: string; mime?: string;
};
export type StaffBlock = {
  possessionDate: string | null;
  softPossessionDate: string | null;
  configurations: StaffConfig[];
  contacts: StaffContact[];
  media: StaffMedia[];
  updatedAt: string | null;
};
/** Staff block with local overlay flags. */
export type StaffView = StaffBlock & {
  /** True when the bundle/server had no staff block for this project. */
  missing: boolean;
  possessionPending: boolean;
  location: { lat: number; lng: number; accuracyM: number; evidence: string; pending: boolean; problem: boolean } | null;
};

/* ---------- leads ---------- */

export type Lead = {
  id: Ref; name: string; phone: string | null; email: string | null; stage: string; priority: string;
  projectId: number | null; projectName: string | null; assignedTo: number | null;
  nextFollowUpAt: string | null; lastContactAt: string | null; createdAt: string;
  pending?: boolean; problem?: boolean; budgetBand?: string | null; notes?: string | null;
};

export type { ConfigFields, ContactFields, LeadFields };
