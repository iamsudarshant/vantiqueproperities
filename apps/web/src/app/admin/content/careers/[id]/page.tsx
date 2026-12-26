import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/admin/Page";
import { SubmitButton } from "@/components/admin/FormControls";
import { Trash } from "@/components/icons";
import { requireRole } from "@/lib/authz";
import { adminGetCareer } from "@/lib/content/store";
import { deleteCareerAction } from "../../actions";
import { CareerForm, type CareerFormInitial } from "./CareerForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Edit opening" };

export default async function EditCareerPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  await requireRole("editor");
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const isNew = id === "new";
  const c = isNew ? null : /^\d{1,15}$/.test(id) ? await adminGetCareer(Number(id)) : null;
  if (!isNew && !c) notFound();
  const initial: CareerFormInitial = c
    ? { id: c.id, title: c.title, location: c.location ?? "", employmentType: c.employmentType, summary: c.summary ?? "", body: c.body ?? "", status: c.status, sortOrder: String(c.sortOrder) }
    : { id: null, title: "", location: "", employmentType: "full_time", summary: "", body: "", status: "draft", sortOrder: "0" };
  return (
    <div className="space-y-6">
      <PageHeader back={{ href: "/admin/content/careers", label: "Careers" }} title={c ? c.title : "New opening"} description="Only add real openings. Status Open publishes it on /careers." />
      <CareerForm initial={initial} saved={sp.saved === "1"} />
      {c && (
        <form action={deleteCareerAction} className="border-t border-line pt-6">
          <input type="hidden" name="id" value={c.id} />
          <SubmitButton variant="danger" pendingLabel="Deleting…" confirm="Delete this opening permanently?" icon={<Trash size={16} aria-hidden />}>Delete opening</SubmitButton>
        </form>
      )}
    </div>
  );
}
