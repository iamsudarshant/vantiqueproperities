/**
 * Locked placeholders for the public project page (lib/access). They take no data and no children, so nothing of a
 * locked section or field ever reaches the HTML or the RSC payload: only the module's title and a sign-in link.
 */
import Link from "next/link";
import { LockSimple } from "@phosphor-icons/react/dist/ssr";
import { Badge } from "@/components/admin/Page";
import { SectionHeading } from "@/components/ui";
import { linkCls } from "./primitives";

/** Element id of a locked module ("m-land" -> "m-land-locked"): the nav links to it, the data module id never appears. */
export const lockedId = (id: string) => `${id}-locked`;

export function LockedModule({ n, id, title, signInHref }: { n: number; id: string; title: string; signInHref: string }) {
  const lid = lockedId(id);
  return (
    <section id={lid} aria-labelledby={`${lid}-title`} className="scroll-mt-32 lg:scroll-mt-24" data-locked={lid}>
      <SectionHeading id={`${lid}-title`} eyebrow={`Module ${String(n).padStart(2, "0")}`} aside={<Badge>Locked</Badge>}>
        {title}
      </SectionHeading>
      <div className="mt-4 flex gap-3 rounded-lg border border-dashed border-line-strong bg-surface-2 p-4 text-sm" data-state="locked">
        <span aria-hidden className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-surface-3 text-ink-2">
          <LockSimple size={20} />
        </span>
        <p className="min-w-0 text-ink-2">
          This section is available to the Vantique team.{" "}
          <Link href={signInHref} className={linkCls}>Sign in</Link> if you are on the team, or ask us about this project using the enquiry form.
        </p>
      </div>
    </section>
  );
}

/** Inline placeholder for a locked field value. */
export function LockedValue({ signInHref }: { signInHref?: string }) {
  return (
    <span className="inline-flex items-center gap-1 font-normal text-ink-3" data-locked-field>
      <LockSimple size={14} aria-hidden className="shrink-0" />
      {signInHref ? <>Locked — <Link href={signInHref} className="underline underline-offset-2 hover:text-ink">sign in</Link></> : "Locked — sign in"}
    </span>
  );
}
