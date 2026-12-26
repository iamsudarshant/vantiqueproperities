import type { Role } from "@/lib/auth";
import { EditButton } from "./EditButton";

/** Admin editor sections staff can open from the public page. Agents edit the field sections only (decision 2026-12-16). */
const EDIT_SECTIONS: { id: string; label: string; agent: boolean }[] = [
  { id: "details", label: "Details", agent: true },
  { id: "location", label: "Location", agent: true },
  { id: "possession", label: "Possession dates", agent: true },
  { id: "configurations", label: "Prices & configurations", agent: true },
  { id: "media", label: "Photos & videos", agent: true },
  { id: "documents", label: "Documents", agent: true },
  { id: "contacts", label: "Site contacts", agent: true },
  { id: "registrations", label: "Registrations", agent: false },
  { id: "status", label: "Status & planning", agent: false },
];

export function editHref(projectId: number, section?: string): string {
  return section ? `/admin/projects/${projectId}?section=${section}#${section}` : `/admin/projects/${projectId}`;
}

export function canEditSection(role: Role, section: string): boolean {
  const s = EDIT_SECTIONS.find((x) => x.id === section);
  return !!s && (role !== "agent" || s.agent);
}

/** Staff-only bar under the project hero: edit the whole project (admin page) or one section. Editing asks for the MPIN. */
export function StaffEditBar({ projectId, role, unlocked }: { projectId: number; role: Role; unlocked: boolean }) {
  const sections = EDIT_SECTIONS.filter((s) => role !== "agent" || s.agent);
  return (
    <section aria-label="Edit this project (staff)" className="mt-3 rounded-lg border border-dashed border-line-strong bg-surface-2 p-3" data-staff-edit-bar>
      <div className="flex flex-wrap items-center gap-2">
        <EditButton href={editHref(projectId)} label="Edit whole project" unlocked={unlocked} variant="primary" />
        <span className="mx-1 hidden h-6 w-px bg-line sm:inline-block" aria-hidden />
        <span className="w-full text-xs font-medium text-ink-2 sm:w-auto">Or edit one section:</span>
        <ul className="flex flex-wrap gap-2">
          {sections.map((s) => (
            <li key={s.id}>
              <EditButton href={editHref(projectId, s.id)} label={s.label} srLabel="(edit)" unlocked={unlocked} section={s.id} />
            </li>
          ))}
        </ul>
      </div>
      {!unlocked && <p className="mt-2 text-xs text-ink-3">You will be asked for your MPIN before editing.</p>}
    </section>
  );
}
