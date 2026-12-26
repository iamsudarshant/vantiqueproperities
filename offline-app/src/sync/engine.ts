/**
 * Sync engine: the queue in IndexedDB, push (POST /sync, ≤100 ops per call, in order), chunked uploads, pull
 * (GET /changes from the saved cursor), the leads cache, and the triggers ('online', every 60 s while visible,
 * "Sync now"). The rules themselves are in queue-core.ts and merge.ts (pure, tested).
 */
import { DEFAULT_LEAD_OPTIONS, type LeadOptions } from "../core/domain.ts";
import { ApiError, NetworkError, call } from "./api.ts";
import * as idb from "./idb.ts";
import { backoffMs, checkChangesPage, nextChunk, toOverrides, type Override } from "./merge.ts";
import { applyResults, counts, dependents, discard as discardCore, enqueue, nextBatch, reissue, resolveRefs } from "./queue-core.ts";
import { uuid } from "./ops.ts";
import { queueOwnerId, serverUrl, session, sessionExpired } from "./session.ts";
import type { Lead, NewItem, Op, QueueItem, SyncResult } from "./types.ts";

export type Status = {
  state: "idle" | "syncing" | "offline" | "signed-out" | "expired" | "error" | "no-server";
  lastSync: number | null;
  pending: number;
  failed: number;
  otherUser: number;
  message: string | null;
  /** Upload progress text while a file is being sent. */
  progress: string | null;
};
export type ChangeKind = "queue" | "data" | "status" | "leads";

type OvIndex = Record<string, { removed: boolean; index: unknown | null }>;
export type LeadsCache = { userId: number; leads: Lead[]; options: LeadOptions; fetchedAt: number };

let queue: QueueItem[] = [];
let ovIndex: OvIndex = {};
let idMap: Record<string, number> = {};
let leadsCache: LeadsCache | null = null;
let metaCursor = 0;
const locked = new Set<string>();
let running: Promise<void> | null = null;
let failures = 0;
let nextAllowedAt = 0;
let checkedMe = false;
const st: Status = { state: "idle", lastSync: null, pending: 0, failed: 0, otherUser: 0, message: null, progress: null };

const listeners = new Set<(k: ChangeKind) => void>();
export function onChange(f: (k: ChangeKind) => void) {
  listeners.add(f);
}
const emit = (k: ChangeKind) => listeners.forEach((f) => { try { f(k); } catch (e) { console.error(e); } });

function recount() {
  Object.assign(st, counts(queue, queueOwnerId()));
}
function setStatus(p: Partial<Status>) {
  Object.assign(st, p);
  recount();
  emit("status");
}
export const status = (): Readonly<Status> => {
  recount();
  return st;
};
export const items = (): readonly QueueItem[] => queue;
export const idMapNow = (): Readonly<Record<string, number>> => idMap;
export const leads = (): LeadsCache | null => (leadsCache && leadsCache.userId === session()?.user.id ? leadsCache : null);
export const leadOptions = (): LeadOptions => leadsCache?.options ?? DEFAULT_LEAD_OPTIONS;

/* ---------- persistence ---------- */

async function persist(next: QueueItem[]) {
  const before = new Map(queue.map((x) => [x.opId, x]));
  const after = new Set(next.map((x) => x.opId));
  const puts = next.filter((x) => before.get(x.opId) !== x).map((x) => [x] as [unknown]);
  const dels = [...before.keys()].filter((k) => !after.has(k));
  await idb.write("queue", puts, dels);
  const blobDels = dels.filter((k) => before.get(k)?.type === "media.upload");
  if (blobDels.length) await idb.write("blobs", [], blobDels);
  queue = next.sort((a, b) => a.seq - b.seq);
  recount();
}
async function replaceItems(changed: QueueItem[]) {
  if (!changed.length) return;
  const m = new Map(changed.map((x) => [x.opId, x]));
  await persist(queue.map((x) => m.get(x.opId) ?? x));
}

/** Loads the queue, overrides index and caches. Call once after unlock. */
export async function init(opts: { metaCursor?: number | null }) {
  metaCursor = Number.isInteger(opts.metaCursor) ? Number(opts.metaCursor) : 0;
  queue = (await idb.getAll<QueueItem>("queue")).sort((a, b) => a.seq - b.seq);
  ovIndex = (await idb.kvGet<OvIndex>("ovIndex")) ?? {};
  idMap = (await idb.kvGet<Record<string, number>>("idMap")) ?? {};
  leadsCache = (await idb.kvGet<LeadsCache>("leads")) ?? null;
  st.lastSync = (await idb.kvGet<number>("lastSync")) ?? null;
  recount();
  startTriggers();
}

/** Server overrides of the bundled index: id → { removed, index }. */
export function overrides(): Map<number, { removed: boolean; index: unknown | null }> {
  return new Map(Object.entries(ovIndex).map(([k, v]) => [Number(k), v]));
}
export async function overrideDetail<D>(id: number): Promise<Override<unknown, D> | undefined> {
  if (!ovIndex[id]) return undefined;
  return idb.get<Override<unknown, D>>("projects", id);
}

/* ---------- local changes ---------- */

/** Queues a change (coalescing with pending ones) and stores its file, if any. Applied locally at once. */
export async function add(item: NewItem, blob?: Blob) {
  if (blob) await idb.write("blobs", [[blob, item.opId]]);
  await persist(enqueue(queue, item, locked));
  emit("queue");
  soon();
}
export async function blobFor(opId: string): Promise<Blob | undefined> {
  return idb.get<Blob>("blobs", opId);
}
/** Discards an item and everything that refers to it. Returns how many items went. */
export async function discard(opId: string): Promise<number> {
  if (locked.has(opId)) throw new Error("This change is being sent right now. Try again in a moment.");
  const r = discardCore(queue, opId);
  await persist(r.queue);
  emit("queue");
  return r.removed.length;
}
/**
 * Sends a failed item again. The server remembers each opId with its first result, so a failed op (and any failed
 * op that depends on it) goes out under a new opId; an upload starts a fresh upload session.
 */
function retried(q: QueueItem[], opId: string): QueueItem[] {
  const it = q.find((x) => x.opId === opId);
  if (!it || it.status !== "failed" || locked.has(opId)) return q;
  if (it.type === "media.upload") {
    return q.map((x) => (x.opId === opId ? { ...x, status: "pending" as const, error: null, upload: x.upload ? { ...x.upload, uploadId: null, chunkBytes: null, received: 0 } : x.upload } : x));
  }
  const ids = [opId, ...dependents(q, opId).filter((d) => q.find((x) => x.opId === d)?.status === "failed")];
  let next = q;
  for (const id of ids) {
    const fresh = uuid();
    next = reissue(next, id, fresh).map((x) => (x.opId === fresh ? { ...x, status: "pending" as const, error: null, tries: 0 } : x));
  }
  return next;
}
export async function retry(opId: string) {
  await persist(retried(queue.slice(), opId));
  emit("queue");
  soon();
}
export async function retryAll() {
  let q = queue.slice();
  for (const it of queue) if (it.status === "failed" && it.userId === queueOwnerId()) q = retried(q, it.opId);
  await persist(q);
  emit("queue");
  soon();
}
/** Items queued under another account (they can only be sent by that user). */
export async function discardOtherUsers() {
  const me = queueOwnerId();
  await persist(queue.filter((x) => x.status === "done" || x.userId === me));
  emit("queue");
}

/* ---------- sync ---------- */

let soonTimer: ReturnType<typeof setTimeout> | undefined;
function soon() {
  clearTimeout(soonTimer);
  soonTimer = setTimeout(() => void syncNow(false), 1500);
}

class RetryLater extends Error {}

/** Runs one sync round (push, uploads, pull, leads). Concurrent calls share the running round. */
export function syncNow(manual = true): Promise<void> {
  running ??= round(manual).finally(() => { running = null; });
  return running;
}

async function round(manual: boolean) {
  const s = session();
  if (!serverUrl()) return setStatus({ state: "no-server", message: "Set the server address in Settings." });
  if (!s) return setStatus({ state: sessionExpired() ? "expired" : "signed-out", message: sessionExpired() ? "Sign in again to sync." : "Sign in to sync." });
  if (!manual && Date.now() < nextAllowedAt) return;
  if (!manual && !navigator.onLine) return setStatus({ state: "offline", message: "Offline. Changes are saved on this device." });
  setStatus({ state: "syncing", message: "Syncing…", progress: null });
  try {
    if (!checkedMe) {
      const me = await call<{ user: typeof s.user }>("/api/offline/me");
      checkedMe = true;
      if (me?.user && me.user.id === s.user.id && (me.user.role !== s.user.role || me.user.name !== s.user.name)) {
        localStorage.setItem("vqo.session", JSON.stringify({ ...s, user: me.user }));
      }
    }
    const confirmedBefore = new Set(queue.filter((x) => x.status === "done").map((x) => x.opId));
    await push(s.user.id);
    await uploads(s.user.id);
    for (const x of queue) if (x.status === "done") confirmedBefore.add(x.opId);
    const changed = await pull();
    await refreshLeads(s.user.id);
    // The pull now has the server's copy of everything confirmed before it: drop those items.
    await persist(queue.filter((x) => !(x.status === "done" && confirmedBefore.has(x.opId))));
    failures = 0;
    nextAllowedAt = 0;
    st.lastSync = Date.now();
    await idb.kvSet("lastSync", st.lastSync);
    if (changed) emit("data");
    emit("queue");
    setStatus({ state: "idle", message: null, progress: null });
  } catch (e) {
    emit("queue");
    if (e instanceof ApiError && e.status === 401) {
      checkedMe = false;
      setStatus({ state: "expired", message: "Your sign-in has expired. Sign in again; your unsynced changes are kept.", progress: null });
    } else if (e instanceof ApiError && e.status === 429) {
      nextAllowedAt = Date.now() + e.retryAfter;
      setStatus({ state: "error", message: `The server asked to slow down. Next try in ${Math.ceil(e.retryAfter / 1000)} s.`, progress: null });
    } else if (e instanceof RetryLater || e instanceof NetworkError || (e instanceof ApiError && e.status >= 500)) {
      failures++;
      nextAllowedAt = Date.now() + backoffMs(failures);
      const offline = !navigator.onLine;
      setStatus({ state: offline ? "offline" : "error", message: offline ? "Offline. Changes are saved on this device." : e instanceof RetryLater ? "The server is busy. Will retry shortly." : (e as Error).message, progress: null });
    } else {
      failures++;
      nextAllowedAt = Date.now() + backoffMs(failures);
      setStatus({ state: "error", message: (e as Error).message || "Sync failed.", progress: null });
      console.error(e);
    }
  }
}

const toOp = (x: QueueItem): Op => ({ opId: x.opId, type: x.type as Op["type"], at: x.at, data: x.data });

async function push(userId: number) {
  for (let guard = 0; guard < 1000; guard++) {
    const batch = nextBatch(queue, userId);
    if (!batch.length) return;
    batch.forEach((x) => locked.add(x.opId));
    let res: { results?: SyncResult[] };
    try {
      res = await call<{ results?: SyncResult[] }>("/api/offline/sync", { method: "POST", body: { ops: batch.map(toOp) }, timeoutMs: 60_000 });
    } finally {
      batch.forEach((x) => locked.delete(x.opId));
    }
    if (!Array.isArray(res.results)) throw new NetworkError("The server's sync answer was incomplete.");
    // Items may have been rewritten locally while the batch was in flight; apply results to the current copies
    // only when they were not changed in the meantime.
    const current = new Map(queue.map((x) => [x.opId, x]));
    const a = applyResults(batch, res.results);
    const updates = a.updated.filter((u) => current.get(u.opId) === batch.find((b) => b.opId === u.opId));
    await replaceItems(updates);
    if (Object.keys(a.ids).length) {
      idMap = { ...idMap, ...a.ids };
      const keys = Object.keys(idMap);
      if (keys.length > 2000) for (const k of keys.slice(0, keys.length - 2000)) delete idMap[k];
      await idb.kvSet("idMap", idMap);
      await replaceItems(resolveRefs(queue, idMap));
    }
    emit("queue");
    if (a.retryLater) throw new RetryLater("busy");
    if (!a.updated.length) throw new RetryLater("no progress");
  }
}

const PERMANENT_UPLOAD = new Set([400, 403, 404, 413, 415, 422]);

async function uploads(userId: number) {
  for (const it of queue.filter((x) => x.type === "media.upload" && x.status === "pending" && x.userId === userId)) {
    try {
      await uploadOne(it);
    } catch (e) {
      if (e instanceof ApiError && PERMANENT_UPLOAD.has(e.status)) {
        await replaceItems([{ ...(queue.find((x) => x.opId === it.opId) ?? it), status: "failed", error: e.message, tries: it.tries + 1 }]);
        emit("queue");
        continue;
      }
      throw e;
    }
  }
}

async function uploadOne(item: QueueItem) {
  const blob = await idb.get<Blob>("blobs", item.opId);
  if (!blob) {
    await replaceItems([{ ...item, status: "failed", error: "The file is no longer stored on this device. Discard this item and add the file again." }]);
    return;
  }
  let it = item;
  let u = { ...it.upload!, size: blob.size };
  const save = async () => {
    it = { ...it, upload: { ...u } };
    await replaceItems([it]);
  };
  locked.add(it.opId);
  try {
    for (let restart = 0; restart < 2; restart++) {
      if (u.uploadId == null || !u.chunkBytes) {
        const r = await call<{ id: string | number; chunkBytes: number }>("/api/offline/uploads?op=start", { method: "POST", body: { ...it.data, size: blob.size } });
        if (r?.id == null || !(r.chunkBytes > 0)) throw new NetworkError("The server's upload answer was incomplete.");
        u = { ...u, uploadId: r.id, chunkBytes: r.chunkBytes, received: 0 };
        await save();
      }
      const id = encodeURIComponent(String(u.uploadId));
      let restartNeeded = false;
      for (let c = nextChunk(u.received, blob.size, u.chunkBytes!); c; c = nextChunk(u.received, blob.size, u.chunkBytes!)) {
        setStatus({ progress: `Uploading ${u.fileName}: ${Math.floor((c.start / Math.max(1, blob.size)) * 100)}%` });
        try {
          const r = await call<{ received: number }>(`/api/offline/uploads?id=${id}&offset=${c.start}`, { method: "PUT", raw: blob.slice(c.start, c.end), timeoutMs: 180_000 });
          u.received = Number.isInteger(r?.received) ? r.received : c.end;
        } catch (e) {
          if (e instanceof ApiError && e.status === 409 && Number.isInteger(e.body?.received)) {
            u.received = Number(e.body!.received); // resume from what the server has
          } else if (e instanceof ApiError && (e.status === 404 || e.status === 400) && restart === 0) {
            // Unknown or expired upload session (the server answers 400 or 404): start a new session once.
            u = { ...u, uploadId: null, chunkBytes: null, received: 0 };
            restartNeeded = true;
            await save();
            break;
          } else throw e;
        }
        await save();
      }
      if (restartNeeded) continue;
      const done = await call<{ mediaId: number }>(`/api/offline/uploads?op=complete&id=${id}&projectId=${encodeURIComponent(String(it.projectId))}`, { method: "POST", body: {}, timeoutMs: 120_000 });
      await replaceItems([{ ...it, status: "done", error: null, serverId: Number.isInteger(done?.mediaId) ? done.mediaId : null }]);
      await idb.write("blobs", [], [it.opId]);
      emit("queue");
      return;
    }
    throw new ApiError(400, "The server did not accept the upload after a restart.", null, 0, null);
  } finally {
    locked.delete(item.opId);
    setStatus({ progress: null });
  }
}

/** Pulls the change feed from the saved cursor. Returns true when any project changed. */
async function pull(): Promise<boolean> {
  let cursor = (await idb.kvGet<number>("cursor")) ?? metaCursor ?? 0;
  let changed = false;
  for (let page = 0; page < 500; page++) {
    const p = checkChangesPage<unknown, unknown>(await call(`/api/offline/changes?after=${cursor}&limit=200`, { timeoutMs: 60_000 }), cursor);
    const ovs = toOverrides(p.projects);
    if (ovs.length) {
      await idb.write("projects", ovs.map((o) => [o] as [unknown]));
      for (const o of ovs) ovIndex[o.id] = { removed: o.removed, index: o.index };
      await idb.kvSet("ovIndex", ovIndex);
      changed = true;
    }
    cursor = p.cursor;
    await idb.kvSet("cursor", cursor);
    if (!p.more) break;
  }
  return changed;
}

export async function refreshLeads(userId: number) {
  const r = await call<{ leads: Lead[]; options?: Partial<LeadOptions> }>("/api/offline/leads", { timeoutMs: 45_000 });
  if (!Array.isArray(r?.leads)) throw new NetworkError("The server's lead list was incomplete.");
  const o = r.options ?? {};
  const options: LeadOptions = {
    contactMethods: o.contactMethods?.length ? o.contactMethods : DEFAULT_LEAD_OPTIONS.contactMethods,
    contactOutcomes: o.contactOutcomes?.length ? o.contactOutcomes : DEFAULT_LEAD_OPTIONS.contactOutcomes,
    followUpTypes: o.followUpTypes?.length ? o.followUpTypes : DEFAULT_LEAD_OPTIONS.followUpTypes,
    budgetBands: o.budgetBands?.length ? o.budgetBands : DEFAULT_LEAD_OPTIONS.budgetBands,
    enquiryTypes: o.enquiryTypes?.length ? o.enquiryTypes : DEFAULT_LEAD_OPTIONS.enquiryTypes,
  };
  leadsCache = { userId, leads: r.leads, options, fetchedAt: Date.now() };
  await idb.kvSet("leads", leadsCache);
  emit("leads");
}

/** Sign-out: forget the cached leads (personal data). The queue stays. */
export async function forgetLeads() {
  leadsCache = null;
  checkedMe = false;
  await idb.kvDel("leads");
  emit("leads");
}

/* ---------- triggers ---------- */

let triggers = false;
function startTriggers() {
  if (triggers) return;
  triggers = true;
  window.addEventListener("online", () => { nextAllowedAt = 0; void syncNow(false); });
  window.addEventListener("offline", () => setStatus({ state: "offline", message: "Offline. Changes are saved on this device." }));
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && navigator.onLine) void syncNow(false); });
  setInterval(() => {
    if (document.visibilityState === "visible" && navigator.onLine) void syncNow(false);
  }, 60_000);
  void syncNow(false);
}
