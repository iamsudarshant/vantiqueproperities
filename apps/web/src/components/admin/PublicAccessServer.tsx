import "server-only";
import { PUBLIC_ACCESS_REGISTRY, getGlobalAccess, listAccessRules, type AccessItem } from "@/lib/access";
import { PublicAccessProjectPanel, type OverrideOption, type ProjectOverride } from "./PublicAccessProjectPanel";

const ITEMS = PUBLIC_ACCESS_REGISTRY as readonly AccessItem[];
const SECTION_LABEL = new Map(ITEMS.filter((i) => i.kind === "section").map((i) => [i.key, i.label]));
/** Admin label of an item's group: its section's label, or the section itself. */
export const groupOf = (i: AccessItem) => (i.kind === "section" ? "Sections" : SECTION_LABEL.get(i.section ?? "") ?? "Always team only");

/** Server part of the per-project "Public access" panel (Admin → Projects → [id]; render it for admins only). */
export async function ProjectPublicAccess({ projectId }: { projectId: number }) {
  const [rules, global] = await Promise.all([listAccessRules(projectId), getGlobalAccess()]);
  const byKey = new Map<string, (typeof rules)[number]>(rules.map((r) => [r.key, r]));
  const overrides: ProjectOverride[] = ITEMS.filter((i) => byKey.has(i.key)).map((i) => {
    const r = byKey.get(i.key)!;
    return {
      key: i.key, label: i.label, group: groupOf(i), isPublic: r.isPublic, globalPublic: global[i.key as keyof typeof global],
      sensitive: !!i.sensitive, updatedAt: r.updatedAt, updatedBy: r.updatedBy,
    };
  });
  const options: OverrideOption[] = ITEMS.filter((i) => i.lockable && !byKey.has(i.key)).map((i) => ({
    key: i.key, label: i.label, group: groupOf(i), globalPublic: global[i.key as keyof typeof global], sensitive: !!i.sensitive,
  }));
  return <PublicAccessProjectPanel projectId={projectId} overrides={overrides} options={options} />;
}
