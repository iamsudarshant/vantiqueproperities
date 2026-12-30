/**
 * Area pins: a project whose site is not known, placed at the middle of its PIN code or locality (owner decision 2026-12-30).
 * They are stored as 'geocoded' with an accuracy of 1.5 km or more, are shown as "Location approximate (± …)", and still count as
 * needing a real pin: any better location replaces them, and nothing measures distances or publishes coordinates from them.
 * Every other method stores 1,000 m or finer. Pure (used by scripts too).
 */
export const AREA_PIN_M = 1500;

export const isAreaPin = (accuracyM: number | string | null | undefined): boolean => accuracyM != null && Number(accuracyM) >= AREA_PIN_M;

/** SQL: no location yet, or only an area pin. `alias` is the projects table alias. */
export const needsPinSql = (alias = "p") => `(${alias}.location_status = 'pending' OR (${alias}.location_status = 'geocoded' AND COALESCE(${alias}.location_accuracy_m, 0) >= ${AREA_PIN_M}))`;
/** SQL: located at the site itself, not at the middle of an area. */
export const hasSitePinSql = (alias = "p") => `(${alias}.location_status = 'verified' OR (${alias}.location_status = 'geocoded' AND COALESCE(${alias}.location_accuracy_m, 0) < ${AREA_PIN_M}))`;
