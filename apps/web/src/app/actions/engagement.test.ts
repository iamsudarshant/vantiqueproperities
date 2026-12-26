import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  query: vi.fn(async (...a: unknown[]) => (a.length ? [{ id: 3, n: 0 }] : []) as unknown[]),
  execute: vi.fn(async (...a: unknown[]) => ({ affectedRows: a.length ? 1 : 0 })),
}));
vi.mock("@/lib/db", () => db);
const auth = vi.hoisted(() => {
  const RANK = { user: 0, agent: 1, editor: 2, admin: 3 } as const;
  type R = keyof typeof RANK;
  return {
    getCurrentUser: vi.fn(async (): Promise<{ id: number; email: string; fullName: null; role: R } | null> => ({ id: 9, email: "u@x", fullName: null, role: "user" })),
    hasRole: (u: { role: R } | null, min: R) => !!u && RANK[u.role] >= RANK[min],
  };
});
vi.mock("@/lib/auth", () => auth);
const enquiries = vi.hoisted(() => ({ createEnquiry: vi.fn(async () => 77) }));
vi.mock("@/lib/enquiries", () => enquiries);
vi.mock("@/lib/rate-limit", () => ({ clientIp: async () => "1.1.1.1", hit: () => ({ ok: true, retryAfterS: 0 }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

import { deleteSavedSearch, saveSearch, submitEnquiry, toggleSavedProject } from "./engagement";

beforeEach(() => vi.clearAllMocks());

/** Regression: object arguments reached mysql2, which expands them into `key = value` SQL. */
describe("engagement server actions validate client arguments", () => {
  it("toggleSavedProject ignores non-string slugs", async () => {
    for (const bad of [{ slug: 1 }, ["a"], 5, null, ""]) {
      expect(await toggleSavedProject(bad as never)).toEqual({});
    }
    expect(db.query).not.toHaveBeenCalled();
    await toggleSavedProject("ok-slug");
    expect(db.query).toHaveBeenCalledWith(expect.any(String), ["ok-slug"]);
  });
  it("deleteSavedSearch ignores non-integer ids", async () => {
    for (const bad of [{ id: 1 }, "1", 0, -2, 1.5]) await deleteSavedSearch(bad as never);
    expect(db.execute).not.toHaveBeenCalled();
    await deleteSavedSearch(4);
    expect(db.execute).toHaveBeenCalledWith(expect.stringContaining("user_id = ?"), [4, 9]);
  });
  it("saveSearch rejects non-string input instead of throwing", async () => {
    expect(await saveSearch({ a: 1 } as never, "q=1")).toEqual({ error: "Invalid search." });
    expect(await saveSearch("Thane 2BHK", ["x"] as never)).toEqual({ error: "Invalid search." });
    expect(db.execute).not.toHaveBeenCalled();
  });
});

function enquiryForm(): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries({ projectSlug: "p-1", name: "Asha Buyer", phone: "9876543210", enquiryType: "general", consent: "on", message: "Call me" })) f.set(k, v);
  return f;
}

/** Owner decision 2 / contract C12: agents and admins get no enquiry form, and the action refuses them too. */
describe("submitEnquiry refuses staff", () => {
  it.each(["agent", "editor", "admin"] as const)("%s: neutral error, no enquiry row", async (role) => {
    auth.getCurrentUser.mockResolvedValueOnce({ id: 5, email: "s@x", fullName: null, role });
    const res = await submitEnquiry({}, enquiryForm());
    expect(res.ok).toBeUndefined();
    expect(res.error).toMatch(/for buyers/i);
    expect(enquiries.createEnquiry).not.toHaveBeenCalled();
    expect(db.execute).not.toHaveBeenCalled();
  });
  it("buyers and anonymous visitors still submit", async () => {
    expect(await submitEnquiry({}, enquiryForm())).toEqual({ ok: true, id: 77 });
    auth.getCurrentUser.mockResolvedValueOnce(null);
    expect(await submitEnquiry({}, enquiryForm())).toEqual({ ok: true, id: 77 });
    expect(enquiries.createEnquiry).toHaveBeenCalledTimes(2);
    expect(enquiries.createEnquiry).toHaveBeenLastCalledWith(expect.objectContaining({ name: "Asha Buyer" }), expect.objectContaining({ userId: null }));
  });
});

describe("submitEnquiry when saving fails", () => {
  it("returns a friendly error and the typed values instead of throwing", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    enquiries.createEnquiry.mockRejectedValueOnce(new Error("Deadlock found when trying to get lock"));
    const res = await submitEnquiry({}, enquiryForm());
    expect(res.ok).toBeUndefined();
    expect(res.error).toMatch(/could not be saved/);
    expect(res.values).toMatchObject({ name: "Asha Buyer", phone: "9876543210", message: "Call me", consent: "on" });
    err.mockRestore();
  });
});
