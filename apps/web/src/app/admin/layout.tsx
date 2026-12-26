import type { Metadata } from "next";
import { AdminNav } from "@/components/admin/AdminNav";
import { redirect } from "next/navigation";
import { requireRole } from "@/lib/authz";
import { navUnreadCount } from "@/lib/crm/notifications";

export const metadata: Metadata = { title: "Admin", robots: { index: false, follow: false } };

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  // Agents and above; non-staff get a 404 (see requireRole). Each page also guards its own minimum role.
  const user = await requireRole("agent");
  // An admin-reset (temporary) MPIN must be replaced before any admin work.
  if (user.mustChangeMpin) redirect("/account/security?required=1");
  // In-app reminders are generated lazily here (throttled to once per 5 minutes per user); never throws.
  const unread = await navUnreadCount(user);
  return (
    <div className="mx-auto max-w-[1400px] px-4 pb-16 md:grid md:grid-cols-[208px_minmax(0,1fr)] md:gap-8 md:pt-8">
      <AdminNav role={user.role} email={user.label} unread={unread} />
      <main className="min-w-0 pt-6 md:pt-0">{children}</main>
    </div>
  );
}
