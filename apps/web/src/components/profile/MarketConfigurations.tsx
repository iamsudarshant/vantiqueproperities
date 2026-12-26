/**
 * Project page: price and configurations with carpet areas (docs/MARKET_DATA.md → Public display).
 * Shows only verified, developer-published and cited public values, each with its source and date.
 * Automated portal reads and internal-only portal entries never reach this component.
 */
import { ConfidenceTag } from "@/components/ui";
import { formatInr, formatMonthYear } from "@/lib/format";
import type { MarketConfigRow, ProjectMarket } from "@/lib/market/store";
import { formatAreaRange } from "@/lib/market/parse";
import { linkInText, ProfileSection, ScrollArea, tdCls, thCls, type HeadingLevel } from "./shared";

export function priceText(min: number | null | undefined, max: number | null | undefined): string {
  if (!min) return "Unavailable";
  const lo = formatInr(min);
  const hi = max ? formatInr(max) : lo;
  return hi !== lo && hi !== "Unavailable" ? `${lo} – ${hi}` : lo;
}

const BASIS_TAG: Record<MarketConfigRow["basis"], string> = { verified: "verified", developer_claim: "indicative", staff_cited: "indicative", manual_cited: "indicative", portal_listed: "indicative" };

function SourceCell({ label, url }: { label: string; url: string | null }) {
  return url ? (
    <a href={url} target="_blank" rel="noopener nofollow" className="underline underline-offset-2 hover:text-ink">{label}</a>
  ) : (
    <>{label}</>
  );
}

export function MarketConfigurations({ market, headingLevel }: { market: ProjectMarket; headingLevel?: HeadingLevel }) {
  const { price, priceOnRequest, configurations, reraConfigurations, possession } = market;
  return (
    <ProfileSection level={headingLevel}
      id="configs"
      title="Price & configurations"
      provenance={
        <p className="mt-3 text-xs text-ink-3">
          Prices and sizes are as published by the cited source on the date shown and can change; confirm with the developer before booking.
          Carpet area is the RERA carpet area. Listing-portal photos are never shown.
        </p>
      }
    >
      <div className="mt-2">
        {price ? (
          <p className="text-sm">
            <span className="text-lg font-semibold tabular-nums text-ink">{priceText(price.priceMin, price.priceMax)}</span>{" "}
            {price.priceBasis === "all_inclusive" && <span className="text-xs text-ink-2">all-inclusive </span>}
            <span className="block text-xs text-ink-2 sm:inline">
              <ConfidenceTag level={price.basis === "verified" ? "verified" : "indicative"} /> <SourceCell label={price.label} url={price.sourceUrl} />
            </span>
          </p>
        ) : priceOnRequest ? (
          <p className="text-sm text-ink">
            Price on request <span className="text-xs text-ink-2">(<SourceCell label={`${priceOnRequest.sourceName}, ${priceOnRequest.asOf}`} url={priceOnRequest.sourceUrl} />)</span>.{" "}
            <a href="#enquire" className={linkInText}>Ask for the price sheet</a>.
          </p>
        ) : (
          <p className="text-sm text-ink-2">
            No sourced price yet. <a href="#enquire" className={linkInText}>Ask the developer with the enquiry form</a>.
          </p>
        )}
        {possession && (
          <p className="mt-1 text-xs text-ink-2">
            Possession stated by source: <span className="font-medium text-ink">{possession.value === "ready" ? "Ready to move" : formatMonthYear(`${possession.value}-01`)}</span>{" "}
            (<SourceCell label={possession.sourceLabel} url={possession.sourceUrl} />). The MahaRERA completion date above is the binding one.
          </p>
        )}
      </div>

      {configurations.length > 0 && (() => {
        // Staff (signed in) also see the sellable price; it is never loaded for public viewers.
        const staffCols = configurations.some((c) => c.sellablePrice !== undefined);
        return (
        <ScrollArea label="Configurations and prices" className="mt-3">
          <table className="w-full min-w-[560px] text-sm">
            <caption className="pb-1 text-left text-xs font-medium text-ink-2">Configurations: carpet area and price, per source</caption>
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className={thCls}>Type</th>
                <th scope="col" className={thCls}>Carpet (sq ft)</th>
                <th scope="col" className={thCls}>{staffCols ? "Builder asking" : "Price"}</th>
                {staffCols && <th scope="col" className={thCls}>Sellable <span className="font-normal text-ink-3">(staff)</span></th>}
                <th scope="col" className={thCls}>Source</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {configurations.map((c, i) => (
                <tr key={`${c.label}-${i}`}>
                  <th scope="row" className={`${tdCls} text-left font-medium text-ink`}>{c.label}</th>
                  <td className={`${tdCls} tabular-nums`}>{formatAreaRange(c.carpetMin, c.carpetMax)}</td>
                  <td className={`${tdCls} tabular-nums`}>{priceText(c.priceMin, c.priceMax)}</td>
                  {staffCols && <td className={`${tdCls} tabular-nums`} data-sellable>{c.sellablePrice != null ? priceText(c.sellablePrice, null) : "—"}</td>}
                  <td className={`${tdCls} text-xs text-ink-2`}>
                    <ConfidenceTag level={BASIS_TAG[c.basis]} /> <SourceCell label={c.sourceLabel} url={c.sourceUrl} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollArea>
        );
      })()}

      {reraConfigurations.length > 0 && (
        <ScrollArea label="Carpet areas filed with MahaRERA" className="mt-3">
          <table className="w-full min-w-[420px] text-sm">
            <caption className="pb-1 text-left text-xs font-medium text-ink-2">As filed with MahaRERA (carpet area, units)</caption>
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className={thCls}>Type</th>
                <th scope="col" className={thCls}>Carpet (sq ft)</th>
                <th scope="col" className={thCls}>Units</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {reraConfigurations.map((c) => (
                <tr key={c.label}>
                  <th scope="row" className={`${tdCls} text-left font-medium text-ink`}>{c.label}</th>
                  <td className={`${tdCls} tabular-nums`}>{formatAreaRange(c.carpetMin, c.carpetMax)}</td>
                  <td className={`${tdCls} tabular-nums`}>{c.units?.toLocaleString("en-IN") ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollArea>
      )}

      {configurations.length === 0 && reraConfigurations.length === 0 && (
        <p className="mt-2 text-sm text-ink-2">No sourced configurations or carpet areas yet.</p>
      )}
    </ProfileSection>
  );
}
