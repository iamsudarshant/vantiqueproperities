import { notFound } from "next/navigation";
import { PageHeader } from "@/components/admin/Page";
import { RequiredNote } from "@/components/admin/Field";
import { ActionForm } from "@/components/crm/ActionForm";
import { BuyerFields } from "@/components/crm/BuyerFields";
import { Plus } from "@/components/icons";
import { cardCls } from "@/components/ui";
import { requireRole } from "@/lib/authz";
import { assignableStaff } from "@/lib/crm/leads";
import { canManageCrm } from "@/lib/crm/scope";
import { createBuyerAction } from "../actions";

export const dynamic = "force-dynamic";

/** Add a buyer by hand (editors and admins). */
export default async function NewBuyerPage() {
  const me = await requireRole("agent");
  if (!canManageCrm(me)) notFound();
  const staff = await assignableStaff();
  return (
    <div className="space-y-6">
      <PageHeader back={{ href: "/admin/buyers", label: "All buyers" }} title="Add buyer" description="Record only people who asked to be contacted." />
      <div className={`${cardCls} max-w-3xl p-4 md:p-6`}>
        <ActionForm action={createBuyerAction} submitLabel="Add buyer" pendingLabel="Saving…" size="md" label="Add buyer" icon={<Plus size={16} aria-hidden />}>
          <RequiredNote />
          <BuyerFields staff={staff} canAssign />
        </ActionForm>
      </div>
    </div>
  );
}
