import { Info } from "@/components/icons";
import { PUBLIC_MAX_PAGE } from "@/lib/access";

/**
 * Shown instead of cards when a public visitor reaches the deepest page they may open, or their daily card budget
 * (lib/public-list.ts). Plain guidance, never an error.
 */
export function ListLimitNotice({ kind }: { kind: "depth" | "budget" }) {
  return (
    <div role="status" data-list-limit={kind} className="mt-4 flex items-start gap-2 rounded-lg border border-line bg-surface-2 p-4 text-sm text-ink">
      <Info size={20} aria-hidden className="shrink-0 text-ink-2" />
      <p>
        {kind === "depth"
          ? `Results are shown up to page ${PUBLIC_MAX_PAGE}. Narrow the list with a search or filters to see other projects.`
          : "You have viewed a lot of project listings today. Please come back later, or contact us if you need more."}
      </p>
    </div>
  );
}
