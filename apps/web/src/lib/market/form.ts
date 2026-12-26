/** Shared constants and types for the manual market-capture form (client + server). */
export const CONFIG_ROWS = 8;

export type EntryDefaults = {
  sourceCode: string;
  sourceUrl: string;
  priceMin: string;
  priceMax: string;
  priceBasis: string;
  priceOnRequest: boolean;
  possession: string;
  configs: Array<{ label: string; carpetMin: string; carpetMax: string; priceMin: string; priceMax: string }>;
  /** Where the defaults came from (shown so staff re-check the page). */
  prefillNote: string | null;
};

export const EMPTY_DEFAULTS: EntryDefaults = {
  sourceCode: "developer_official", sourceUrl: "", priceMin: "", priceMax: "", priceBasis: "unknown", priceOnRequest: false, possession: "", configs: [], prefillNote: null,
};

/** Common labels offered in the configuration datalist. */
export const CONFIG_SUGGESTIONS = ["1 RK", "Studio", "1 BHK", "1.5 BHK", "2 BHK", "2.5 BHK", "3 BHK", "3.5 BHK", "4 BHK", "5 BHK", "4 BHK Duplex", "3 BHK Penthouse"];
