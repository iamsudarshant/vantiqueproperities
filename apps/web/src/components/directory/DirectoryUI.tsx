/**
 * Server components for the public directories (/developers, /projects): search box, filter chips, cards.
 * Warm-editorial tokens only (design-system/mmr-property-map/MASTER.md).
 */
import Link from "next/link";
import type { ReactNode } from "react";
import { Buildings, CalendarBlank, CaretRight, MagnifyingGlass, MapPin } from "@/components/icons";
import { btn, inputCls, StatusChip } from "@/components/ui";
import type { DirectoryCard, DirectoryProjectCard } from "@/lib/developer-directory";
import { TYPE_LABEL } from "@/lib/filters";
import { formatMonthYear } from "@/lib/format";
import { optimizedSrc } from "@/lib/image-url";

export function SearchBox({ id, label, name = "q", value, placeholder, hidden, hint }: {
  id: string; label: string; name?: string; value: string; placeholder: string; hidden?: Record<string, string | null>; hint?: ReactNode;
}) {
  return (
    <form role="search" aria-label={label} className="max-w-2xl">
      {Object.entries(hidden ?? {}).map(([k, v]) => (v ? <input key={k} type="hidden" name={k} value={v} /> : null))}
      <label htmlFor={id} className="block text-sm font-medium text-ink">{label}</label>
      <div className="mt-1 flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <MagnifyingGlass size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3" aria-hidden />
          <input id={id} name={name} type="search" defaultValue={value} placeholder={placeholder} maxLength={80} aria-describedby={hint ? `${id}-hint` : undefined} className={`${inputCls} pl-9`} />
        </div>
        <button type="submit" className={btn({ variant: "primary" })}>Search</button>
      </div>
      {hint && <p id={`${id}-hint`} className="mt-1 text-xs text-ink-3">{hint}</p>}
    </form>
  );
}

/** A row of link chips (one selected), e.g. area or A–Z filters. Horizontally scrollable on small screens. */
export function ChipNav({ label, items, scroll }: { label: string; items: Array<{ href: string; label: ReactNode; active: boolean; title?: string }>; scroll?: boolean }) {
  return (
    <nav aria-label={label} className={scroll ? "-mx-4 overflow-x-auto px-4 pb-1 md:mx-0 md:overflow-visible md:px-0" : undefined}>
      <ul className={`flex gap-1.5 ${scroll ? "w-max md:w-auto md:flex-wrap" : "flex-wrap"}`}>
        {items.map((i) => (
          <li key={i.href}>
            <Link
              href={i.href}
              aria-current={i.active ? "page" : undefined}
              title={i.title}
              className={`tap inline-flex min-h-9 min-w-9 items-center justify-center rounded-full border px-3 text-sm font-medium transition-colors duration-150 ${
                i.active ? "border-navy bg-navy text-on-accent" : "border-line bg-surface text-ink-2 hover:border-line-strong hover:text-ink"
              }`}
            >
              {i.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

const initials = (name: string) =>
  name.replace(/^(m\/s\.?|messrs\.?|the)\s+/i, "").split(/\s+/).filter((w) => /[A-Za-z]/.test(w)).slice(0, 2).map((w) => w.replace(/[^A-Za-z]/g, "")[0]?.toUpperCase() ?? "").join("") || "?";

export function DeveloperCardView({ d, showArea }: { d: DirectoryCard; showArea?: string | null }) {
  return (
    <li className="relative flex flex-col rounded-lg border border-line bg-surface p-4 shadow-xs transition-shadow duration-150 focus-within:shadow-sm hover:shadow-sm" data-developer-card={d.slug}>
      <div className="flex items-start gap-3">
        {d.logo ? (
          // eslint-disable-next-line @next/next/no-img-element -- approved logo from local or S3 storage (is_public + display_approved)
          <img src={optimizedSrc(d.logo, 96)} alt="" width={44} height={44} loading="lazy" decoding="async" className="h-11 w-11 shrink-0 rounded-md border border-line bg-surface object-contain p-1" />
        ) : (
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-md bg-accent-soft font-display text-sm font-semibold text-accent-strong" aria-hidden>
            {initials(d.name)}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold leading-snug text-ink">
            <Link href={`/developers/${d.slug}`} className="rounded-sm after:absolute after:inset-0 after:rounded-lg after:content-[''] hover:underline">
              {d.name}
            </Link>
          </h2>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-2">
            <span className="rounded-full bg-pin-ongoing-soft px-2 py-0.5 font-medium tabular-nums text-pin-ongoing">{d.active.toLocaleString("en-IN")} ongoing</span>
            <span className="tabular-nums">{d.projects.toLocaleString("en-IN")} {d.projects === 1 ? "project" : "projects"}</span>
            {d.kind === "brand" && d.entities > 1 && <span className="tabular-nums">· {d.entities} legal entities</span>}
            {showArea && d.inArea != null && <span className="tabular-nums">· {d.inArea} in {showArea}</span>}
          </p>
        </div>
        <CaretRight size={16} className="mt-1 shrink-0 text-ink-3" aria-hidden />
      </div>
      {d.matchedProject && (
        <p className="relative mt-3 rounded-md bg-accent-soft px-2.5 py-1.5 text-sm text-accent-strong" data-matched-project>
          Developer of <strong className="font-semibold">{d.matchedProject.name}</strong>
          {d.matchedProject.more > 0 && <span> and {d.matchedProject.more} more matching</span>}
        </p>
      )}
      {d.knownFor.length > 0 && (
        <p className="mt-3 border-t border-line pt-2.5 text-xs leading-relaxed text-ink-2" data-known-for>
          <span className="font-semibold uppercase tracking-[0.08em] text-ink-3">Known for</span>{" "}
          {d.knownFor.map((k, i) => (
            <span key={k.slug}>
              {i > 0 && " · "}
              <span className="text-ink">{k.name}</span>
              {k.units != null && <span className="tabular-nums text-ink-3"> ({k.units.toLocaleString("en-IN")} units)</span>}
            </span>
          ))}
        </p>
      )}
    </li>
  );
}

export function ProjectIndexCardView({ p }: { p: DirectoryProjectCard }) {
  const type = p.projectType ? TYPE_LABEL[p.projectType] : null;
  const devName = p.brand ?? p.developer;
  const devSlug = p.brandSlug ?? p.developerSlug;
  return (
    <li className="relative flex flex-col rounded-lg border border-line bg-surface p-4 shadow-xs transition-shadow duration-150 focus-within:shadow-sm hover:shadow-sm" data-project-card={p.slug}>
      <div className="flex items-start justify-between gap-2">
        <h2 className="min-w-0 text-base font-semibold leading-snug text-ink">
          <Link href={`/projects/${p.slug}`} className="rounded-sm after:absolute after:inset-0 after:rounded-lg after:content-[''] hover:underline">{p.name}</Link>
        </h2>
        <StatusChip status={p.status} />
      </div>
      <p className="relative z-10 mt-1 text-sm text-ink-2">
        {devName ? (
          <>by {devSlug ? <Link href={`/developers/${devSlug}`} className="font-medium text-accent underline-offset-2 hover:underline">{devName}</Link> : devName}</>
        ) : (
          "Developer unavailable"
        )}
        {type ? ` · ${type}` : ""}
      </p>
      <dl className="mt-3 grid gap-1.5 text-sm text-ink-2">
        <div className="flex items-start gap-2">
          <dt className="flex shrink-0 items-center pt-0.5"><MapPin size={16} className="text-ink-3" aria-hidden /><span className="sr-only">Address</span></dt>
          <dd className="min-w-0 line-clamp-2">{p.address ?? ([p.taluka, p.district].filter(Boolean).join(", ") || "Address unavailable")}</dd>
        </div>
        <div className="flex items-center gap-2">
          <dt className="flex shrink-0 items-center"><CalendarBlank size={16} className="text-ink-3" aria-hidden /><span className="sr-only">Completion</span></dt>
          <dd className="tabular-nums">Completion {formatMonthYear(p.completion)}</dd>
        </div>
        <div className="flex items-center gap-2">
          <dt className="flex shrink-0 items-center"><Buildings size={16} className="text-ink-3" aria-hidden /><span className="sr-only">Units</span></dt>
          <dd className="tabular-nums">{p.totalUnits != null ? `${p.totalUnits.toLocaleString("en-IN")} units` : "Units unavailable"}</dd>
        </div>
      </dl>
      <p className="mt-auto border-t border-line pt-2.5 font-mono text-xs text-ink-2">{p.reraIds.split(", ")[0] || "–"}</p>
    </li>
  );
}
