import "server-only";
import { publicPageCapped, visiblePages, type AccessResolver } from "./access";
import type { SessionUser } from "./auth";
import { consumeCardBudget } from "./security/card-budget";

/**
 * One guard for every paginated project list a public visitor can open (owner decision 2026-11-24: customers and
 * anonymous visitors must never be able to take the whole data set):
 *  - page depth: past lib/access PUBLIC_MAX_PAGE no cards are loaded (`limited: "depth"`), and pagination stops there;
 *  - daily card budget (lib/security/card-budget.ts): cards beyond it are withheld (`limited: "budget"`).
 * Staff (agent and above) pass straight through. Redaction of the cards themselves stays with the caller
 * (lib/access redactCards), as before.
 */
export type GuardedList<T> = { items: T[]; total: number; page: number; pageSize: number; totalPages: number; limited: "depth" | "budget" | null };

export async function guardPublicList<T>(opts: {
  user: SessionUser | null;
  access: Pick<AccessResolver, "staff">;
  page: number;
  route: string;
  load: (page: number) => Promise<{ items: T[]; total: number; pageSize: number }>;
}): Promise<GuardedList<T>> {
  const { access, page } = opts;
  if (publicPageCapped(access, page)) {
    const head = await opts.load(1); // totals only
    return { items: [], total: head.total, page, pageSize: head.pageSize, totalPages: visiblePages(access, pagesOf(head)), limited: "depth" };
  }
  const data = await opts.load(page);
  const totalPages = visiblePages(access, pagesOf(data));
  if (!access.staff && data.items.length) {
    const b = await consumeCardBudget(opts.user, data.items.length, opts.route);
    if (!b.ok) return { items: [], total: data.total, page, pageSize: data.pageSize, totalPages, limited: "budget" };
  }
  return { items: data.items, total: data.total, page, pageSize: data.pageSize, totalPages, limited: null };
}

const pagesOf = (d: { total: number; pageSize: number }) => Math.max(1, Math.ceil(d.total / Math.max(1, d.pageSize)));
