import { beforeEach, describe, expect, it, vi } from "vitest";

const lib = vi.hoisted(() => ({
  approveCandidate: vi.fn(async () => {}),
  rejectCandidate: vi.fn(async () => {}),
  bulkApprove: vi.fn(async () => ({ approved: 1, skipped: 0 })),
  setManualLocation: vi.fn(async () => {}),
  clearLocation: vi.fn(async () => {}),
}));
vi.mock("@/lib/locations", () => lib);
vi.mock("@/lib/authz", () => ({ assertRole: vi.fn(async () => ({ id: 7, email: "e@x", fullName: null, role: "admin" })) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { bulkApproveAction, clearLocationAction, reviewCandidateAction, setManualLocationAction } from "./actions";

beforeEach(() => vi.clearAllMocks());

describe("reviewCandidateAction (regression: non-'approve' used to mean reject)", () => {
  it("approves and rejects only on the exact enum values", async () => {
    expect((await reviewCandidateAction(5, "approve")).ok).toBe(true);
    expect(lib.approveCandidate).toHaveBeenCalledWith(5, 7);
    expect((await reviewCandidateAction(6, "reject")).ok).toBe(true);
    expect(lib.rejectCandidate).toHaveBeenCalledWith(6, 7);
  });
  it.each(["APPROVE", "", "delete", null, undefined, 1])("refuses decision %j without touching data", async (d) => {
    const r = await reviewCandidateAction(5, d as never);
    expect(r.ok).toBe(false);
    expect(lib.approveCandidate).not.toHaveBeenCalled();
    expect(lib.rejectCandidate).not.toHaveBeenCalled();
  });
  it.each([0, -1, 1.5, NaN, "5"])("refuses candidate id %j", async (id) => {
    expect((await reviewCandidateAction(id as never, "reject")).ok).toBe(false);
    expect(lib.rejectCandidate).not.toHaveBeenCalled();
  });
});

describe("other location actions validate their arguments", () => {
  it("bulkApprove refuses low or non-numeric scores", async () => {
    expect((await bulkApproveAction(0.5)).ok).toBe(false);
    expect((await bulkApproveAction("0.9" as never)).ok).toBe(false);
    expect(lib.bulkApprove).not.toHaveBeenCalled();
    expect((await bulkApproveAction(0.9)).ok).toBe(true);
  });
  it("setManualLocation refuses non-numbers and non-string evidence", async () => {
    expect((await setManualLocationAction(1, NaN, 72.8, "site plan")).ok).toBe(false);
    expect((await setManualLocationAction(1, 19, 72.8, { x: 1 } as never)).ok).toBe(false);
    expect(lib.setManualLocation).not.toHaveBeenCalled();
    expect((await setManualLocationAction(1, 19, 72.8, "  site plan  ")).ok).toBe(true);
    expect(lib.setManualLocation).toHaveBeenCalledWith(1, 19, 72.8, "site plan", 7, undefined);
    // Device GPS accuracy (2026-12-16) is saved when plausible, ignored otherwise.
    await setManualLocationAction(1, 19, 72.8, "GPS fix", 8.6);
    expect(lib.setManualLocation).toHaveBeenLastCalledWith(1, 19, 72.8, "GPS fix", 7, 9);
    await setManualLocationAction(1, 19, 72.8, "GPS fix", 99999);
    expect(lib.setManualLocation).toHaveBeenLastCalledWith(1, 19, 72.8, "GPS fix", 7, undefined);
  });
  it("clearLocation needs a reason string", async () => {
    expect((await clearLocationAction(1, "   ")).ok).toBe(false);
    expect((await clearLocationAction(1, 42 as never)).ok).toBe(false);
    expect(lib.clearLocation).not.toHaveBeenCalled();
  });
});
