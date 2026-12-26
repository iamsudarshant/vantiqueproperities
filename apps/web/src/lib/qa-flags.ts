/** Human-readable descriptions of registry QA flags (set by the importer; see DATA_DICTIONARY.md). */
export const QA_FLAG_LABELS: Record<string, string> = {
  completion_date_passed: "Ongoing, but the proposed completion date has passed",
  missing_promoter: "Promoter name missing in filing",
  placeholder_like_name: "Name looks like a plot/survey descriptor",
  thane_district_with_panvel_pincode: "Filed under Thane district with a Panvel-area pincode",
  proposed_before_original_completion: "Proposed completion earlier than original",
  pincode_outside_mmr_ranges: "Pincode outside MMR ranges",
  invalid_or_missing_pincode: "Pincode missing or invalid",
  very_large_unit_count: "Very large unit count (>3,000) — review",
  completion_before_registration: "Completion date before registration date",
  missing_original_completion: "Original completion date missing",
  invalid_total_units: "Unit count not a positive integer",
  unknown_status: "Unrecognised status",
  unknown_project_type: "Unrecognised project type",
  missing_from_snapshot: "Absent from the latest registry snapshot",
};

export function qaLabel(flag: string): string {
  return QA_FLAG_LABELS[flag] ?? flag;
}
