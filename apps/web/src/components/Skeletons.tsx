/**
 * Skeleton loaders for route loading states (the loading.tsx files under app/). Same outer sizes as the real pages, so nothing
 * shifts when the content arrives. Server component; pulse is off with prefers-reduced-motion.
 */
const bar = "animate-pulse rounded bg-surface-3 motion-reduce:animate-none";

export function SkeletonLine({ className = "" }: { className?: string }) {
  return <div aria-hidden className={`${bar} h-4 ${className}`} />;
}

export function SkeletonCard() {
  return (
    <div aria-hidden className="rounded-lg border border-line bg-surface p-4">
      <div className={`${bar} h-5 w-3/5`} />
      <div className={`${bar} mt-2 h-4 w-2/5`} />
      <div className={`${bar} mt-1.5 h-4 w-1/3`} />
    </div>
  );
}

/** A list or directory page: title, filter row and a grid of cards. */
export function ListPageSkeleton({ label }: { label: string }) {
  return (
    <main className="mx-auto max-w-6xl px-4 py-8" aria-busy="true">
      <p className="sr-only" role="status">{label}</p>
      <div className={`${bar} h-8 w-72 max-w-full`} />
      <div className={`${bar} mt-3 h-4 w-96 max-w-full`} />
      <div className="mt-6 flex gap-2">
        {[0, 1, 2].map((i) => <div key={i} className={`${bar} h-9 w-28`} />)}
      </div>
      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 9 }, (_, i) => <SkeletonCard key={i} />)}
      </div>
    </main>
  );
}

/** A detail page (project, developer, area, article): header, hero block and two columns of sections. */
export function DetailPageSkeleton({ label }: { label: string }) {
  return (
    <main className="mx-auto max-w-6xl px-4 py-8" aria-busy="true">
      <p className="sr-only" role="status">{label}</p>
      <div className={`${bar} h-4 w-40`} />
      <div className={`${bar} mt-4 h-9 w-2/3`} />
      <div className={`${bar} mt-3 h-4 w-1/3`} />
      <div className={`${bar} mt-6 h-56 w-full rounded-lg`} />
      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-4">
          {[0, 1, 2].map((i) => (
            <div key={i} className="rounded-lg border border-line bg-surface p-5">
              <div className={`${bar} h-5 w-48`} />
              <SkeletonLine className="mt-4 w-full" />
              <SkeletonLine className="mt-2 w-11/12" />
              <SkeletonLine className="mt-2 w-4/5" />
            </div>
          ))}
        </div>
        <div className={`${bar} h-72 rounded-lg`} />
      </div>
    </main>
  );
}
