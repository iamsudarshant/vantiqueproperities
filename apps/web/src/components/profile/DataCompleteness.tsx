import type { ProfileQuality } from "@/lib/profile";
import { ProfileSection, tdCls, thCls, ScrollArea, type HeadingLevel } from "./shared";

function Meter({ value, label }: { value: number; label: string }) {
  return (
    <span className="flex items-center gap-2">
      <span aria-hidden className="relative h-2 w-24 shrink-0 overflow-hidden rounded-full border border-line-strong bg-surface-3">
        <span className="absolute inset-y-0 left-0 bg-navy" style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
      </span>
      <span className="text-xs tabular-nums text-ink-2">{label}</span>
    </span>
  );
}

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/**
 * "Data completeness": how much of the target profile we hold (0–100), by component, with what is missing.
 * This is a data-gap indicator, not a rating of the project or the developer.
 */
export function DataCompleteness({ quality, headingLevel }: { quality: ProfileQuality[]; headingLevel?: HeadingLevel }) {
  if (!quality.length) return null;
  return (
    <ProfileSection level={headingLevel} id="completeness" title="Data completeness">
      <p className="mt-2 text-sm text-ink-2">
        How complete our record is, not a rating of the project. Missing items are data we have not captured yet.
      </p>
      {quality.map((q) => {
        const coreOnly = q.components.find((c) => c.key === "core")?.items.filter((i) => i.earned > 0).length ?? 0;
        return (
          <div key={q.reraId} className="mt-4">
            <p className="flex flex-wrap items-baseline gap-x-2">
              {quality.length > 1 && <span className="font-mono text-xs text-ink-2">{q.reraId}</span>}
              <span className="text-2xl font-semibold tabular-nums text-ink">{q.score}</span>
              <span className="text-sm text-ink-2">out of 100</span>
            </p>
            {coreOnly <= 11 && q.score < 60 && (
              <p className="mt-1 text-xs text-ink-3">Only the registry summary has been captured so far; MahaRERA page details, promoter and other checks are pending.</p>
            )}
            <ScrollArea label="Completeness by component">
              <table className="w-full min-w-[560px] text-sm">
                <caption className="sr-only">Completeness by component{quality.length > 1 ? ` for ${q.reraId}` : ""}: points earned and what is missing</caption>
                <thead>
                  <tr className="border-b border-line">
                    <th scope="col" className={thCls}>Component</th>
                    <th scope="col" className={thCls}>Points</th>
                    <th scope="col" className={thCls}>Missing</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {q.components.map((c) => (
                    <tr key={c.key}>
                      <th scope="row" className={`${tdCls} text-left font-medium text-ink`}>{c.label}</th>
                      <td className={tdCls}><Meter value={(c.earned / c.weight) * 100} label={`${fmt(c.earned)} of ${c.weight}`} /></td>
                      <td className={`${tdCls} text-xs text-ink-2`}>
                        {c.missing.length === 0 ? (
                          "Nothing missing"
                        ) : c.missing.length <= 3 ? (
                          c.missing.join("; ")
                        ) : (
                          <details>
                            <summary className="tap cursor-pointer rounded-sm">{c.missing.length} items missing</summary>
                            <ul className="mt-1 list-disc space-y-0.5 pl-4">{c.missing.map((m) => <li key={m}>{m}</li>)}</ul>
                          </details>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollArea>
          </div>
        );
      })}
      <p className="mt-3 text-xs text-ink-3">
        Weights: core RERA 40, unit types 15, promoter and company registry 15, litigation screening 10, images and logo 10, market and location 10.
        {quality[0]?.storedAt ? ` Last recomputed in bulk ${quality[0].storedAt}; shown live from current data.` : " Computed live from current data."}
      </p>
    </ProfileSection>
  );
}
