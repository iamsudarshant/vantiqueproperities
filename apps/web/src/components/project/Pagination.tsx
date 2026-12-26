import Link from "next/link";
import { ArrowLeft, ArrowRight } from "@/components/icons";
import { btn } from "@/components/ui";

/** Previous / next pagination with icons + text. Renders nothing when there is only one page. */
export function Pagination({ page, prevHref, nextHref, totalPages }: { page: number; prevHref?: string | null; nextHref?: string | null; totalPages?: number }) {
  if (!prevHref && !nextHref) return null;
  return (
    <nav aria-label="Pagination" className="mt-6 flex items-center justify-between gap-3 border-t border-line pt-4">
      {prevHref ? (
        <Link href={prevHref} rel="prev" className={btn({ variant: "secondary" })}>
          <ArrowLeft size={16} aria-hidden />
          Previous
        </Link>
      ) : (
        <span />
      )}
      <p className="text-sm tabular-nums text-ink-2">
        Page {page.toLocaleString("en-IN")}
        {totalPages ? ` of ${totalPages.toLocaleString("en-IN")}` : ""}
      </p>
      {nextHref ? (
        <Link href={nextHref} rel="next" className={btn({ variant: "secondary" })}>
          Next
          <ArrowRight size={16} aria-hidden />
        </Link>
      ) : (
        <span />
      )}
    </nav>
  );
}
