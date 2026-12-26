import { getCurrentUser, hasRole } from "@/lib/auth";
import { manualQueueCsv } from "@/lib/pipeline/exports";
import { logRequestEvent } from "@/lib/security/request";

export const dynamic = "force-dynamic";

/** Manual-review queue as CSV: jobs in manual_queue / blocked_* plus open conflict_log rows (editors and admins). */
export async function GET() {
  const user = await getCurrentUser();
  if (!user || !hasRole(user, "editor")) return new Response("Not found", { status: 404 });
  const csv = await manualQueueCsv();
  await logRequestEvent({
    category: "export", severity: "info", event: "export.manual_review_queue", userId: user.id, route: "/admin/pipeline/export",
    detail: { bytes: csv.length }, always: true,
  });
  const date = new Date().toISOString().slice(0, 10);
  return new Response(`﻿${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="manual_review_queue_${date}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
