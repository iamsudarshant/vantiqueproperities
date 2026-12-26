/**
 * Single-series line chart (server-rendered SVG): one measure, one axis, no legend (the title names it).
 * Each point has a larger invisible hit target with a native tooltip; a table view sits underneath.
 */
type Point = { at: string; value: number | null };

const W = 600;
const H = 160;
const PAD = { l: 48, r: 12, t: 12, b: 24 };

export function TrendChart({ title, points, format }: { title: string; points: Point[]; format: (v: number) => string }) {
  const data = points.filter((p): p is { at: string; value: number } => p.value != null);
  if (data.length < 2) {
    return (
      <figure className="space-y-1">
        <figcaption className="text-sm font-semibold text-ink">{title}</figcaption>
        <p className="text-sm text-ink-3">Not enough runs yet for a trend ({data.length} so far).</p>
      </figure>
    );
  }
  const vals = data.map((d) => d.value);
  let min = Math.min(...vals);
  let max = Math.max(...vals);
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const x = (i: number) => PAD.l + (i / (data.length - 1)) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - (v - min) / (max - min)) * (H - PAD.t - PAD.b);
  const d = data.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const last = data.at(-1)!;
  const summary = `${title}: ${format(data[0].value)} on ${data[0].at} to ${format(last.value)} on ${last.at} UTC, range ${format(Math.min(...vals))}–${format(Math.max(...vals))}.`;
  const hitW = Math.max(6, (W - PAD.l - PAD.r) / data.length);

  return (
    <figure className="space-y-2">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-semibold text-ink">{title}</span>
        <span className="text-sm tabular-nums text-ink-2">Latest {format(last.value)}</span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={summary}>
        {[min, max].map((v) => (
          <g key={v}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} className="stroke-line" strokeWidth={1} />
            <text x={PAD.l - 6} y={y(v) + 4} textAnchor="end" className="fill-ink-3 text-[11px] tabular-nums">{format(v)}</text>
          </g>
        ))}
        <text x={PAD.l} y={H - 6} className="fill-ink-3 text-[11px]">{data[0].at.slice(5, 16)}</text>
        <text x={W - PAD.r} y={H - 6} textAnchor="end" className="fill-ink-3 text-[11px]">{last.at.slice(5, 16)}</text>
        <path d={d} fill="none" className="stroke-accent" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        <circle cx={x(data.length - 1)} cy={y(last.value)} r={4} className="fill-accent stroke-white" strokeWidth={2} />
        {data.map((p, i) => (
          <rect key={i} x={x(i) - hitW / 2} y={PAD.t} width={hitW} height={H - PAD.t - PAD.b} fill="transparent">
            <title>{`${p.at} UTC: ${format(p.value)}`}</title>
          </rect>
        ))}
      </svg>
      <details className="text-sm">
        <summary className="cursor-pointer text-accent">Show as table</summary>
        <div className="mt-2 max-h-56 overflow-auto rounded-md border border-line">
          <table className="w-full text-sm">
            <caption className="sr-only">{title} per run</caption>
            <thead><tr><th scope="col" className="px-3 py-1 text-left text-xs text-ink-2">Run (UTC)</th><th scope="col" className="px-3 py-1 text-right text-xs text-ink-2">Value</th></tr></thead>
            <tbody>
              {[...data].reverse().map((p, i) => (
                <tr key={i} className="border-t border-line"><td className="px-3 py-1 tabular-nums">{p.at}</td><td className="px-3 py-1 text-right tabular-nums">{format(p.value)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
