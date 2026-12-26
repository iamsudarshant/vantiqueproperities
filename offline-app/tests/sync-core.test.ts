import { test } from "node:test";
import assert from "node:assert/strict";
import * as ops from "../src/sync/ops.ts";
import { applyResults, counts, dependents, discard, enqueue, nextBatch, overlayLeads, overlayStaff, pendingLocations, resolveRefs } from "../src/sync/queue-core.ts";
import { backoffMs, checkChangesPage, mergeRows, nextChunk, pickDetail, retryAfterMs, toOverrides } from "../src/sync/merge.ts";
import type { ConfigFields, ContactFields, QueueItem, StaffBlock } from "../src/sync/types.ts";

const U = { userId: 12 };
const cfg = (o: Partial<ConfigFields> = {}): ConfigFields => ({
  configType: "standard", unitType: "2BHK", convertedFrom: null, jodiUnits: [], customLabel: null,
  carpetMin: 650, carpetMax: 700, askingPrice: 18000000, sellablePrice: null, unitsAvailable: 4, notes: null, ...o,
});
const contact = (o: Partial<ContactFields> = {}): ContactFields => ({
  role: "sales_manager", name: "Asha", designation: null, phone: "+919876543210", altPhone: null, email: null, notes: null, isPrimary: true, ...o,
});
function q(...items: ReturnType<typeof ops.configAdd>[]): QueueItem[] {
  let out: QueueItem[] = [];
  for (const it of items) out = enqueue(out, it);
  return out;
}

test("op builders follow the contract", () => {
  const a = ops.configAdd(5, cfg(), U);
  assert.match(a.opId, /^[0-9a-f-]{36}$/);
  assert.equal(a.type, "config.add");
  assert.match(a.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.deepEqual(Object.keys(a.data).sort(), ["askingPrice", "carpetMax", "carpetMin", "configType", "convertedFrom", "customLabel", "jodiUnits", "notes", "projectId", "sellablePrice", "unitType", "unitsAvailable"]);
  const u = ops.configUpdate(5, 77, cfg(), U);
  assert.equal(u.data.configId, 77);
  assert.equal(u.data.projectId, 5);
  assert.deepEqual(ops.configDelete(5, "op:x", U).data, { projectId: 5, configId: "op:x" });
  assert.deepEqual(ops.possession(5, "2027-06-30", null, U).data, { projectId: 5, possessionDate: "2027-06-30", softPossessionDate: null });
  assert.equal(ops.location(5, 19.123456789, 72.9, 8, "On-site GPS fix ±8 m", U).data.lat, 19.1234568);
  const l = ops.leadCreate({ name: "R", phone: "+919876543210", email: null, projectId: null, budgetBand: null, enquiryType: "", notes: null }, U);
  assert.equal(l.data.enquiryType, "site_visit");
  assert.deepEqual(Object.keys(ops.followupAdd("op:" + l.opId, "2026-12-20T10:00:00Z", "call", null, U).data), ["leadId", "dueAt", "type", "notes"]);
  const m = ops.mediaUpload(5, "gallery", "Lobby", { name: "a/b.jpg", size: 10, type: "image/jpeg" }, U);
  assert.equal(m.data.rights, "owned");
  assert.equal(m.data.fileName, "a_b.jpg");
});

test("editing a pending add rewrites the add (coalescing)", () => {
  const add = ops.configAdd(5, cfg(), U);
  let queue = q(add);
  queue = enqueue(queue, ops.configUpdate(5, ops.opRef(add.opId), cfg({ askingPrice: 19000000 }), U));
  assert.equal(queue.length, 1);
  assert.equal(queue[0].type, "config.add");
  assert.equal(queue[0].data.askingPrice, 19000000);
  assert.equal("configId" in queue[0].data, false);
});

test("a locked (in-flight) add is not rewritten; the edit refers to it", () => {
  const add = ops.configAdd(5, cfg(), U);
  const queue = enqueue(q(add), ops.configUpdate(5, ops.opRef(add.opId), cfg({ notes: "x" }), U), new Set([add.opId]));
  assert.equal(queue.length, 2);
  assert.equal(queue[1].data.configId, `op:${add.opId}`);
});

test("repeat edits of a server record collapse; delete drops pending edits", () => {
  let queue = q(ops.configUpdate(5, 77, cfg({ notes: "a" }), U));
  queue = enqueue(queue, ops.configUpdate(5, 77, cfg({ notes: "b" }), U));
  assert.equal(queue.length, 1);
  assert.equal(queue[0].data.notes, "b");
  queue = enqueue(queue, ops.configDelete(5, 77, U));
  assert.deepEqual(queue.map((x) => x.type), ["config.delete"]);
});

test("deleting a pending add removes it and its dependents; nothing is sent", () => {
  const add = ops.contactAdd(5, contact(), U);
  let queue = q(add, ops.configAdd(5, cfg(), U));
  queue = enqueue(queue, ops.contactUpdate(5, ops.opRef(add.opId), contact({ name: "Asha K" }), U));
  queue = enqueue(queue, ops.contactDelete(5, ops.opRef(add.opId), U));
  assert.deepEqual(queue.map((x) => x.type), ["config.add"]);
});

test("possession and location: newest pending replaces older; other users' ops are kept apart", () => {
  let queue = q(ops.possession(5, "2027-01-01", null, U), ops.possession(6, "2027-01-01", null, U));
  queue = enqueue(queue, ops.possession(5, "2027-06-30", "2027-03-31", U));
  assert.equal(queue.length, 2);
  assert.equal(queue.find((x) => x.projectId === 5)!.data.possessionDate, "2027-06-30");
  queue = enqueue(queue, ops.possession(5, null, null, { userId: 99 }));
  assert.equal(queue.length, 3);
  assert.deepEqual(counts(queue, 12), { pending: 2, failed: 0, otherUser: 1 });
  assert.equal(nextBatch(queue, 12).length, 2);
});

test("seq order is kept and batches are capped at 100", () => {
  let queue: QueueItem[] = [];
  for (let i = 0; i < 130; i++) queue = enqueue(queue, ops.leadCreate({ name: `L${i}`, phone: "+919876543210", email: null, projectId: null, budgetBand: null, enquiryType: "site_visit", notes: null }, U));
  const b = nextBatch(queue, 12);
  assert.equal(b.length, 100);
  assert.equal(b[0].data.name, "L0");
  assert.equal(b[99].data.name, "L99");
});

test("dependents, discard and ref resolution", () => {
  const lead = ops.leadCreate({ name: "R", phone: "+919876543210", email: null, projectId: null, budgetBand: null, enquiryType: "site_visit", notes: null }, U);
  const log = ops.leadContact(ops.opRef(lead.opId), "2026-12-16T08:00:00Z", "call", "reached", null, U);
  const fu = ops.followupAdd(ops.opRef(lead.opId), "2026-12-20T08:00:00Z", "call", null, U);
  const queue = q(lead, log, fu, ops.possession(5, null, null, U));
  assert.deepEqual(dependents(queue, lead.opId).sort(), [log.opId, fu.opId].sort());
  const d = discard(queue, lead.opId);
  assert.equal(d.queue.length, 1);
  assert.equal(d.removed.length, 3);
  const changed = resolveRefs(queue, { [lead.opId]: 41 });
  assert.equal(changed.length, 2);
  assert.ok(changed.every((c) => c.data.leadId === 41));
});

test("applyResults: ok / retry:false / retry:true semantics", () => {
  const items = q(ops.configAdd(5, cfg(), U), ops.configDelete(5, 3, U), ops.possession(5, null, null, U), ops.possession(6, null, null, U));
  const r = applyResults(items, [
    { opId: items[0].opId, ok: true, id: 501 },
    { opId: items[1].opId, ok: false, error: "That configuration no longer exists.", retry: false },
    { opId: items[2].opId, ok: false, error: "busy", retry: true },
  ]);
  assert.equal(r.retryLater, true);
  assert.equal(r.failed, 1);
  assert.deepEqual(r.ids, { [items[0].opId]: 501 });
  assert.equal(r.updated.find((x) => x.opId === items[0].opId)!.status, "done");
  assert.equal(r.updated.find((x) => x.opId === items[1].opId)!.status, "failed");
  assert.equal(r.updated.find((x) => x.opId === items[2].opId)!.status, "pending");
  assert.equal(r.updated.some((x) => x.opId === items[3].opId), false, "nothing after a retry:true failure");
  const all = applyResults(items.slice(0, 1), [{ opId: items[0].opId, ok: true, id: 7 }]);
  assert.equal(all.retryLater, false);
});

test("overlay applies pending edits on the staff block, with flags", () => {
  const base: StaffBlock = {
    possessionDate: "2027-01-01", softPossessionDate: null, updatedAt: null, media: [],
    configurations: [{ id: 77, label: "2 BHK", ...cfg() }, { id: 78, label: "3 BHK", ...cfg({ unitType: "3BHK" }) }],
    contacts: [{ id: 5, ...contact() }],
  };
  const add = ops.configAdd(9, cfg({ configType: "jodi", unitType: null, jodiUnits: ["1BHK", "2BHK"] }), U);
  let queue = q(add, ops.configUpdate(9, 77, cfg({ askingPrice: 1 }), U), ops.configDelete(9, 78, U), ops.contactDelete(9, 5, U),
    ops.possession(9, "2027-06-30", "2027-03-31", U), ops.location(9, 19.1, 72.9, 8, "gps", U), ops.configAdd(10, cfg(), U));
  queue = enqueue(queue, ops.mediaUpload(9, "gallery", null, { name: "x.jpg", size: 5, type: "image/jpeg" }, U));
  const v = overlayStaff(base, queue, 9);
  assert.equal(v.missing, false);
  assert.deepEqual(v.configurations.map((c) => [c.id, c.label, c.pending]), [[77, "2 BHK", true], [`op:${add.opId}`, "Jodi: 1 BHK + 2 BHK", true]]);
  assert.equal(v.configurations[0].askingPrice, 1);
  assert.equal(v.contacts.length, 0);
  assert.equal(v.possessionDate, "2027-06-30");
  assert.equal(v.possessionPending, true);
  assert.equal(v.location?.accuracyM, 8);
  assert.equal(v.media.length, 1);
  assert.equal(v.media[0].status, "queued");
  assert.equal(base.configurations.length, 2, "base not mutated");
  // Confirmed add, before the pull: shown once under its server id, without the pending flag.
  const done = queue.map((x) => (x.opId === add.opId ? { ...x, status: "done" as const, serverId: 600 } : x));
  const v2 = overlayStaff({ ...base, configurations: [...base.configurations, { id: 600, label: "Jodi: 1 BHK + 2 BHK", ...cfg() }] }, done, 9);
  assert.equal(v2.configurations.filter((c) => c.id === 600).length, 1);
  assert.equal(v2.configurations.find((c) => c.id === 600)!.pending, false);
  assert.equal(overlayStaff(null, [], 9).missing, true);
  assert.deepEqual(pendingLocations(queue).get(9), { lat: 19.1, lng: 72.9 });
});

test("leads overlay: offline leads first, pending activity attached", () => {
  const lead = ops.leadCreate({ name: "New", phone: "+919876543210", email: null, projectId: 9, budgetBand: null, enquiryType: "site_visit", notes: null }, U);
  const queue = q(lead, ops.followupAdd(ops.opRef(lead.opId), "2026-12-20T08:00:00Z", "call", null, U), ops.leadContact(41, "2026-12-16T09:00:00Z", "call", "reached", null, U));
  const server = [{ id: 41, name: "Ravi", phone: null, email: null, stage: "contacted", priority: "normal", projectId: null, projectName: null, assignedTo: 12, nextFollowUpAt: null, lastContactAt: null, createdAt: "2026-12-01T00:00:00Z" }];
  const { leads, activity } = overlayLeads(server, queue, (id) => (id === 9 ? "Sky Tower" : null));
  assert.equal(leads[0].name, "New");
  assert.equal(leads[0].projectName, "Sky Tower");
  assert.equal(leads[0].nextFollowUpAt, "2026-12-20T08:00:00Z");
  assert.equal(leads[1].lastContactAt, "2026-12-16T09:00:00Z");
  assert.equal(activity.get("41")?.length, 1);
  assert.equal(activity.get(`op:${lead.opId}`)?.length, 1);
});

test("change feed merge", () => {
  const row = (id: number, n: string) => ({ id, n, lat: null as number | null, lng: null as number | null });
  const page = checkChangesPage<ReturnType<typeof row>, { name: string }>({ cursor: 10, more: false, projects: [
    { id: 2, removed: false, index: row(2, "Two v2"), detail: { name: "Two v2" } }, { id: 3, removed: true }, { id: 9, removed: false, index: row(9, "Nine") },
  ] }, 4);
  const map = new Map(toOverrides(page.projects).map((o) => [o.id, o]));
  const rows = mergeRows([row(1, "One"), row(2, "Two"), row(3, "Three")], map, new Map([[1, { lat: 19, lng: 73 }]]));
  assert.deepEqual(rows.map((r) => r.n), ["One", "Two v2", "Nine"]);
  assert.equal(rows[0].lat, 19);
  assert.equal(pickDetail({ name: "old" }, map.get(2) as never)?.name, "Two v2");
  assert.equal(pickDetail({ name: "old" }, map.get(3) as never), null);
  assert.equal(pickDetail({ name: "old" }, undefined)?.name, "old");
  assert.throws(() => checkChangesPage({ cursor: 3, more: false, projects: [] }, 4));
  assert.throws(() => checkChangesPage({ nope: 1 }, 0));
  assert.equal(checkChangesPage({ cursor: 5, more: true, projects: [] }, 0).more, false, "no infinite loop on empty pages");
});

test("retry-after, backoff and chunks", () => {
  assert.equal(retryAfterMs("120"), 120_000);
  assert.equal(retryAfterMs(null), 60_000);
  assert.equal(retryAfterMs("0"), 1000);
  assert.equal(retryAfterMs(new Date(10_000 + 5000).toUTCString(), 10_000), 5000);
  assert.equal(backoffMs(0), 0);
  assert.equal(backoffMs(1), 30_000);
  assert.equal(backoffMs(3), 120_000);
  assert.equal(backoffMs(50), 15 * 60_000);
  assert.deepEqual(nextChunk(0, 10, 4), { start: 0, end: 4 });
  assert.deepEqual(nextChunk(8, 10, 4), { start: 8, end: 10 });
  assert.equal(nextChunk(10, 10, 4), null);
});

test("fixing or retrying a failed op re-issues it under a new opId (server remembers failures)", async () => {
  const { reissue } = await import("../src/sync/queue-core.ts");
  const lead = ops.leadCreate({ name: "R", phone: "+919876543210", email: null, projectId: null, budgetBand: null, enquiryType: "site_visit", notes: null }, U);
  const fu = ops.followupAdd(ops.opRef(lead.opId), "2026-12-20T08:00:00Z", "call", null, U);
  const queue = q(lead, fu).map((x) => ({ ...x, status: "failed" as const, error: "bad" }));
  const re = reissue(queue, lead.opId, "new-id");
  assert.equal(re[0].opId, "new-id");
  assert.equal(re[1].data.leadId, "op:new-id");
  assert.equal(queue[0].opId, lead.opId, "input not mutated");

  // Editing a failed config.add: rewritten in place, but under the edit's fresh opId, and pending again.
  const add = ops.configAdd(5, cfg(), U);
  const failed = q(add).map((x) => ({ ...x, status: "failed" as const, error: "Price too high" }));
  const edit = ops.configUpdate(5, ops.opRef(add.opId), cfg({ askingPrice: 5 }), U);
  const fixed = enqueue(failed, edit);
  assert.equal(fixed.length, 1);
  assert.equal(fixed[0].type, "config.add");
  assert.equal(fixed[0].opId, edit.opId);
  assert.equal(fixed[0].status, "pending");
  assert.equal(fixed[0].data.askingPrice, 5);
});
