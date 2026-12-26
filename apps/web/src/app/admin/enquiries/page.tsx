import { redirect } from "next/navigation";
import { requireRole } from "@/lib/authz";

export const dynamic = "force-dynamic";

/** Old status filter → lead segment (the 032 status → stage mapping). */
const STATUS_TO_SEGMENT: Record<string, string> = {
  new: "new", contacted: "contacted", qualified: "follow_up", visit: "site_visit", won: "won", lost: "lost", spam: "lost",
};

/**
 * /admin/enquiries is now an alias of /admin/leads (plan F4): old bookmarks, e-mail links and E2E specs keep working.
 * The query string is preserved; the legacy `status` filter becomes the matching `segment` and `assigned=unassigned`
 * becomes `agent=unassigned`.
 */
export default async function EnquiriesAlias({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireRole("agent");
  const sp = await searchParams;
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    for (const value of Array.isArray(v) ? v : v == null ? [] : [v]) {
      if (k === "status") {
        if (STATUS_TO_SEGMENT[value]) out.set("segment", STATUS_TO_SEGMENT[value]);
      } else if (k === "assigned") {
        if (value === "unassigned") out.set("agent", "unassigned");
      } else {
        out.append(k, value);
      }
    }
  }
  const qs = out.toString();
  redirect(qs ? `/admin/leads?${qs}` : "/admin/leads");
}
