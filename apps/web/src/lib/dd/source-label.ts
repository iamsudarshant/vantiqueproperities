/**
 * How project-file evidence is described to users (owner decision 2026-11-18).
 * The underlying evidence files stay in the database for audit, but their file names are never shown;
 * the source is described as the manual assessment of the official MahaRERA website.
 */
export const MAHARERA_ASSESSMENT_DATE = "18/11/2026";
export const MAHARERA_ASSESSMENT_LABEL = `Manual assessment of the MahaRERA official website on ${MAHARERA_ASSESSMENT_DATE}`;
export const MAHARERA_ASSESSMENT_SHORT = `MahaRERA official website (manual assessment, ${MAHARERA_ASSESSMENT_DATE})`;

/** Site-wide data disclaimer (owner request 2026-11-18). */
export const DATA_DISCLAIMER =
  "Information on this site is compiled to the best of the Vantique Properties team's knowledge from public sources, " +
  `including a manual assessment of the MahaRERA official website on ${MAHARERA_ASSESSMENT_DATE}. ` +
  "It may change from time to time and may not reflect the latest position. It is not legal, financial or investment advice; " +
  "please verify independently with the official authorities before making any decision.";

/** Source name of a value corrected by the team in Admin → Projects → [id] (field_provenance.source_name, record_history.source). */
export const ADMIN_EDIT_SOURCE_NAME = "Vantique Properties team correction";
