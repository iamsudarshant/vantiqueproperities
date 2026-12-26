/**
 * Queue logic: coalescing edits into pending ops, cascading discards, resolving "op:" references, applying server
 * results, and overlaying pending changes on the project data. Pure (no IndexedDB, no DOM); tests/queue-core.test.ts.
 */
import { configLabel, type ConfigShape } from "../core/domain.ts";
import { isOpRef, refOpId } from "./ops.ts";
import type { Lead, NewItem, QueueItem, Ref, StaffBlock, StaffConfig, StaffContact, StaffMedia, StaffView, SyncResult } from "./types.ts";

export const MAX_BATCH = 100;

const ENTITY: Record<string, { add: string; update: string; del: string; idKey: string } | undefined> = {
  config: { add: "config.add", update: "config.update", del: "config.delete", idKey: "configId" },
  contact: { add: "contact.add", update: "contact.update", del: "contact.delete", idKey: "contactId" },
};
const REF_KEYS = ["configId", "contactId", "leadId"] as const;

/** An item that may still be rewritten: not yet confirmed, not being sent, and made by the same user. */
function editable(it: QueueItem, locked: ReadonlySet<string>, userId: number | null): boolean {
  return it.status !== "done" && !locked.has(it.opId) && it.userId === userId;
}

const sameRef = (a: unknown, b: unknown) => a != null && b != null && String(a) === String(b);

/**
 * Adds a change to the queue, coalescing where it is safe:
 * - editing a record whose add is still pending rewrites that add (the server only ever sees the final record);
 * - a second edit of the same record replaces the earlier pending edit;
 * - deleting a record whose add is still pending removes the add and everything that refers to it (nothing is sent);
 * - deleting a server record drops its pending edits and queues the delete;
 * - a newer possession date or location replaces the pending one for that project.
 * Items in `locked` (being sent right now) are never rewritten; the new op is appended and refers to them instead.
 * Returns the new queue (sorted by seq). Rewritten items get status "pending" again (fixing a failed op retries it).
 */
export function enqueue(queue: readonly QueueItem[], add: NewItem, locked: ReadonlySet<string> = new Set()): QueueItem[] {
  const q = queue.map((x) => x);
  const nextSeq = q.reduce((m, x) => Math.max(m, x.seq), 0) + 1;
  const fresh: QueueItem = { ...add, seq: nextSeq, status: "pending", error: null, serverId: null, tries: 0 };
  const can = (it: QueueItem) => editable(it, locked, add.userId);
  const rewrite = (i: number, data: Record<string, unknown>) => {
    // A failed op is remembered by the server under its opId: fixing it must go out under a new opId.
    if (q[i].status === "failed") {
      const old = q[i].opId;
      const re = reissue(q, old, add.opId);
      q.splice(0, q.length, ...re);
      i = q.findIndex((x) => x.opId === add.opId);
    }
    q[i] = { ...q[i], data, at: add.at, status: "pending", error: null, tries: 0 };
  };
  const [kind, verb] = add.type.split(".");
  const ent = ENTITY[kind];

  if (ent && verb === "update") {
    const id = add.data[ent.idKey];
    if (isOpRef(id)) {
      const i = q.findIndex((it) => it.opId === refOpId(id) && it.type === ent.add && can(it));
      if (i >= 0) {
        const { [ent.idKey]: _drop, ...fields } = add.data;
        rewrite(i, { ...q[i].data, ...fields });
        return sorted(q);
      }
    }
    const j = lastIndex(q, (it) => it.type === ent.update && sameRef(it.data[ent.idKey], id) && can(it));
    if (j >= 0) {
      rewrite(j, { ...add.data });
      return sorted(q);
    }
    return sorted([...q, fresh]);
  }

  if (ent && verb === "delete") {
    const id = add.data[ent.idKey];
    if (isOpRef(id)) {
      const i = q.findIndex((it) => it.opId === refOpId(id) && it.type === ent.add && can(it));
      if (i >= 0) {
        const gone = new Set([q[i].opId, ...dependents(q, q[i].opId)]);
        // Only drop the add if none of its dependents is being sent right now.
        if ([...gone].every((g) => !locked.has(g))) return sorted(q.filter((it) => !gone.has(it.opId)));
      }
    }
    const kept = q.filter((it) => !(it.type === ent.update && sameRef(it.data[ent.idKey], id) && can(it)));
    return sorted([...kept, fresh]);
  }

  if (add.type === "project.possession" || add.type === "project.location") {
    const j = lastIndex(q, (it) => it.type === add.type && it.projectId === add.projectId && can(it));
    if (j >= 0) {
      rewrite(j, { ...add.data });
      return sorted(q);
    }
  }
  return sorted([...q, fresh]);
}

function lastIndex<T>(a: T[], f: (x: T) => boolean): number {
  for (let i = a.length - 1; i >= 0; i--) if (f(a[i])) return i;
  return -1;
}
const sorted = (q: QueueItem[]) => q.sort((a, b) => a.seq - b.seq);

/**
 * Gives an item a new opId and points every "op:<old>" reference at the new one. Needed to retry a failed op: the
 * server remembers every opId with its first result, so resending the same opId would just repeat the failure.
 */
export function reissue(queue: readonly QueueItem[], oldId: string, newId: string): QueueItem[] {
  const oldRef = `op:${oldId}`;
  return queue.map((it) => {
    let next = it.opId === oldId ? { ...it, opId: newId, error: null } : it;
    for (const k of REF_KEYS) {
      if (next.data[k] === oldRef) next = { ...next, data: { ...next.data, [k]: `op:${newId}` } };
    }
    return next;
  });
}

/** Every queued item that refers (directly or through another item) to the record created by `opId`. */
export function dependents(queue: readonly QueueItem[], opId: string): string[] {
  const out = new Set<string>();
  const stack = [opId];
  while (stack.length) {
    const id = stack.pop()!;
    for (const it of queue) {
      if (out.has(it.opId) || it.opId === opId) continue;
      if (REF_KEYS.some((k) => it.data[k] === `op:${id}`)) {
        out.add(it.opId);
        stack.push(it.opId);
      }
    }
  }
  return [...out];
}

/** Removes an item and everything that depends on it. */
export function discard(queue: readonly QueueItem[], opId: string): { queue: QueueItem[]; removed: string[] } {
  const removed = [opId, ...dependents(queue, opId)];
  const gone = new Set(removed);
  return { queue: queue.filter((it) => !gone.has(it.opId)), removed: removed.filter((id) => queue.some((it) => it.opId === id)) };
}

/** Replaces "op:<id>" references whose record now has a server id. Returns only the items that changed. */
export function resolveRefs(queue: readonly QueueItem[], idMap: Readonly<Record<string, number>>): QueueItem[] {
  const changed: QueueItem[] = [];
  for (const it of queue) {
    if (it.status === "done") continue;
    let data: Record<string, unknown> | null = null;
    for (const k of REF_KEYS) {
      const v = it.data[k];
      if (isOpRef(v) && idMap[refOpId(v)] != null) {
        data ??= { ...it.data };
        data[k] = idMap[refOpId(v)];
      }
    }
    if (data) changed.push({ ...it, data });
  }
  return changed;
}

/** The next batch for POST /sync: this user's pending ops (not uploads), in order, at most 100. */
export function nextBatch(queue: readonly QueueItem[], userId: number | null): QueueItem[] {
  return queue
    .filter((it) => it.status === "pending" && it.type !== "media.upload" && it.userId === userId)
    .sort((a, b) => a.seq - b.seq)
    .slice(0, MAX_BATCH);
}

export type Applied = {
  /** Items to write back (status changes). */
  updated: QueueItem[];
  /** New op → server id entries. */
  ids: Record<string, number>;
  /** A retry:true failure stopped the batch: try again later. */
  retryLater: boolean;
  /** Ops that failed for good in this batch. */
  failed: number;
};

/**
 * Applies a /sync response to the sent items, honouring the contract:
 * ok → done (server id kept); retry:false → failed with the server's message; retry:true → stays pending and
 * nothing after it was applied (the server stops there). Items without a result stay pending.
 */
export function applyResults(sent: readonly QueueItem[], results: readonly SyncResult[]): Applied {
  const byId = new Map(results.map((r) => [r.opId, r]));
  const out: Applied = { updated: [], ids: {}, retryLater: false, failed: 0 };
  for (const it of sent) {
    const r = byId.get(it.opId);
    if (!r) {
      out.retryLater = true; // no result (the server stopped earlier): send it again later
      continue;
    }
    if (r.ok) {
      const id = typeof r.id === "number" ? r.id : null;
      out.updated.push({ ...it, status: "done", error: null, serverId: id });
      if (id != null) out.ids[it.opId] = id;
    } else if (r.retry) {
      out.updated.push({ ...it, tries: it.tries + 1 });
      out.retryLater = true;
      break;
    } else {
      out.updated.push({ ...it, status: "failed", error: r.error || "The server refused this change.", tries: it.tries + 1 });
      out.failed++;
    }
  }
  return out;
}

/* ---------- overlay: pending changes on top of the project data ---------- */

export const EMPTY_STAFF: StaffBlock = { possessionDate: null, softPossessionDate: null, configurations: [], contacts: [], media: [], updatedAt: null };

/** Resolves a record id against confirmed ops: "op:X" → server id when X is confirmed. */
function resolve(id: unknown, idMap: Readonly<Record<string, number>>): Ref {
  if (isOpRef(id)) return idMap[refOpId(id)] ?? id;
  return id as Ref;
}

function flags(it: QueueItem) {
  return { pending: it.status !== "done", problem: it.status === "failed" };
}

function upsert<T extends { id: Ref }>(list: T[], rec: T): T[] {
  const i = list.findIndex((x) => sameRef(x.id, rec.id));
  if (i < 0) return [...list, rec];
  const next = list.slice();
  next[i] = rec;
  return next;
}

/**
 * The project's staff block as the user should see it: the server/bundle copy plus every queued change for the
 * project, in order. Confirmed ("done") items are re-applied too, until the next pull brings the server copy.
 */
export function overlayStaff(base: StaffBlock | null | undefined, queue: readonly QueueItem[], projectId: number, idMap: Readonly<Record<string, number>> = {}): StaffView {
  const v: StaffView = {
    ...(base ?? EMPTY_STAFF),
    configurations: [...(base?.configurations ?? [])],
    contacts: [...(base?.contacts ?? [])],
    media: [...(base?.media ?? [])],
    missing: !base,
    possessionPending: false,
    location: null,
  };
  const ids = { ...idMap };
  for (const it of queue) if (it.serverId != null) ids[it.opId] = it.serverId;

  for (const it of [...queue].sort((a, b) => a.seq - b.seq)) {
    if (it.projectId !== projectId) continue;
    const d = it.data;
    const f = flags(it);
    switch (it.type) {
      case "config.add":
      case "config.update": {
        const id = it.type === "config.add" ? (it.serverId ?? `op:${it.opId}`) : resolve(d.configId, ids);
        if (it.type === "config.update" && !v.configurations.some((c) => sameRef(c.id, id))) break;
        const rec = { ...(d as unknown as StaffConfig), id, label: configLabel(d as unknown as ConfigShape), ...f };
        delete (rec as Record<string, unknown>).projectId;
        delete (rec as Record<string, unknown>).configId;
        v.configurations = upsert(v.configurations, rec);
        break;
      }
      case "config.delete": {
        const id = resolve(d.configId, ids);
        v.configurations = v.configurations.filter((c) => !sameRef(c.id, id));
        break;
      }
      case "contact.add":
      case "contact.update": {
        const id = it.type === "contact.add" ? (it.serverId ?? `op:${it.opId}`) : resolve(d.contactId, ids);
        if (it.type === "contact.update" && !v.contacts.some((c) => sameRef(c.id, id))) break;
        const rec = { ...(d as unknown as StaffContact), id, ...f };
        delete (rec as Record<string, unknown>).projectId;
        delete (rec as Record<string, unknown>).contactId;
        v.contacts = upsert(v.contacts, rec);
        break;
      }
      case "contact.delete": {
        const id = resolve(d.contactId, ids);
        v.contacts = v.contacts.filter((c) => !sameRef(c.id, id));
        break;
      }
      case "project.possession":
        v.possessionDate = (d.possessionDate as string | null) ?? null;
        v.softPossessionDate = (d.softPossessionDate as string | null) ?? null;
        v.possessionPending = f.pending;
        break;
      case "project.location":
        v.location = { lat: Number(d.lat), lng: Number(d.lng), accuracyM: Number(d.accuracyM), evidence: String(d.evidence ?? ""), ...f };
        break;
      case "media.upload": {
        if (it.status === "done" && it.serverId != null && v.media.some((m) => sameRef(m.id, it.serverId))) break;
        const mime = it.upload?.mime ?? "";
        const m: StaffMedia = {
          id: it.serverId ?? `op:${it.opId}`,
          kind: mime.startsWith("video/") ? "video" : mime === "application/pdf" ? "brochure_pdf" : "image",
          role: String(d.role ?? "gallery"), title: (d.title as string | null) ?? String(d.fileName ?? ""), url: null, posterUrl: null,
          isCover: false, status: it.status === "done" ? "processing" : "queued", localOpId: it.opId, mime, ...f,
        };
        v.media = upsert(v.media, m);
        break;
      }
    }
  }
  return v;
}

/** Index-row coordinates with pending location pins applied (so the map pin moves at once). */
export function pendingLocations(queue: readonly QueueItem[]): Map<number, { lat: number; lng: number }> {
  const out = new Map<number, { lat: number; lng: number }>();
  for (const it of [...queue].sort((a, b) => a.seq - b.seq)) {
    if (it.type === "project.location" && it.projectId != null) out.set(it.projectId, { lat: Number(it.data.lat), lng: Number(it.data.lng) });
  }
  return out;
}

export type LeadActivity = { opId: string; type: "lead.contact" | "followup.add"; at: string; data: Record<string, unknown>; pending: boolean; problem: boolean };

/**
 * Leads as the user should see them: the cached server list plus walk-in leads created on this device that the
 * server list does not have yet, and the contact logs / follow-ups still in the queue (keyed by lead id).
 */
export function overlayLeads(server: readonly Lead[], queue: readonly QueueItem[], projectName: (id: number) => string | null = () => null) {
  const ids: Record<string, number> = {};
  for (const it of queue) if (it.serverId != null) ids[it.opId] = it.serverId;
  const leads: Lead[] = server.map((l) => ({ ...l }));
  const activity = new Map<string, LeadActivity[]>();
  for (const it of [...queue].sort((a, b) => a.seq - b.seq)) {
    if (it.type === "lead.create") {
      const id: Ref = it.serverId ?? `op:${it.opId}`;
      if (leads.some((l) => sameRef(l.id, id))) continue;
      const d = it.data;
      const pid = (d.projectId as number | null) ?? null;
      leads.unshift({
        id, name: String(d.name ?? ""), phone: (d.phone as string) ?? null, email: (d.email as string | null) ?? null, stage: "new", priority: "normal",
        projectId: pid, projectName: pid ? projectName(pid) : null, assignedTo: it.userId, nextFollowUpAt: null, lastContactAt: null, createdAt: it.at,
        budgetBand: (d.budgetBand as string | null) ?? null, notes: (d.notes as string | null) ?? null, ...flags(it),
      });
    } else if ((it.type === "lead.contact" || it.type === "followup.add") && it.status !== "done") {
      const key = String(resolve(it.data.leadId, ids));
      const list = activity.get(key) ?? [];
      list.push({ opId: it.opId, type: it.type, at: it.at, data: it.data, ...flags(it) });
      activity.set(key, list);
      const lead = leads.find((l) => String(l.id) === key);
      if (lead) {
        if (it.type === "lead.contact") {
          const t = String(it.data.contactedAt ?? it.at);
          if (!lead.lastContactAt || t > lead.lastContactAt) lead.lastContactAt = t;
        } else {
          const t = String(it.data.dueAt ?? "");
          if (t && (!lead.nextFollowUpAt || t < lead.nextFollowUpAt)) lead.nextFollowUpAt = t;
        }
      }
    }
  }
  return { leads, activity };
}

export function counts(queue: readonly QueueItem[], userId: number | null) {
  let pending = 0, failed = 0, otherUser = 0;
  for (const it of queue) {
    if (it.status === "done") continue;
    if (it.userId !== userId) otherUser++;
    else if (it.status === "failed") failed++;
    else pending++;
  }
  return { pending, failed, otherUser };
}
