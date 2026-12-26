-- MahaRERA public project data supplied by the owner as an export (data/project_details, as of 2026-12-24),
-- imported by apps/web/scripts/import-maharera-export.ts:
--   project_links.csv            registrations (status, dates, units, new projects) + promoter geotag coordinates
--   project_details_summary.csv  per-project details (address, boundaries, land, bank, dates, extensions)
-- The app itself never fetches from the MahaRERA portal (source_registry.maharera_portal stays manual_only).

INSERT INTO sources (code, name, kind, url, licence, attribution, default_confidence, notes)
VALUES (
  'maharera_export',
  'MahaRERA public project data (owner-supplied export)',
  'registry',
  'https://maharerait.maharashtra.gov.in/',
  NULL,
  'Maharashtra Real Estate Regulatory Authority (MahaRERA), public project register',
  'verified',
  'Registration, status, dates, units, address, boundaries, land, bank and geotag values from the MahaRERA public '
  'project register, supplied by the owner as CSV files (data/project_details). Geotag coordinates are the '
  'promoter''s declaration and are only proposed as location candidates after validation.'
)
ON CONFLICT (code) DO NOTHING;

-- Location candidates from the MahaRERA promoter geotag.
ALTER TABLE location_candidates DROP CONSTRAINT location_candidates_method_check;
ALTER TABLE location_candidates ADD CONSTRAINT location_candidates_method_check
  CHECK ("method" IN ('osm_name_match', 'geocoder', 'admin', 'maharera_screenshot', 'portal_listing', 'maharera_geotag'));

-- District-level taluka names used by the MahaRERA register (and already present on older registrations):
-- they name no ward or taluka, so they map to the district itself, like a blank taluka does.
INSERT INTO geo_raw_mappings (raw_district, raw_taluka, area_id)
SELECT v.d, v.t, a.id
  FROM (VALUES ('Mumbai City', 'Mumbai City', 'Mumbai City', 'district'),
               ('Mumbai Suburban', 'Mumbai', 'Mumbai Suburban', 'district'),
               ('Mumbai City', 'Ward D', 'Wards A, B, C, D', 'ward')) AS v(d, t, area, lvl)
  JOIN geo_areas a ON a.name = v.area AND a.level = v.lvl
ON CONFLICT (raw_district, raw_taluka) DO NOTHING;
