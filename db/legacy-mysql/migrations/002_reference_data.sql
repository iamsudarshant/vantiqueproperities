-- 002_reference_data.sql
-- Reference data only (sources, top-level geography). No project records are seeded.

INSERT INTO sources (code, name, kind, url, licence, attribution, default_confidence, notes) VALUES
('askrera_maharera_projects',
 'AskRera — MahaRERA registered projects (CSV)',
 'registry_derived',
 'https://askrera.com/data/maharera-registered-projects/',
 'CC BY 4.0',
 'AskRera analysis of MahaRERA filings, askrera.com/data/maharera-registered-projects/, as of 15 Nov 2026',
 'verified',
 'Compiled by AskRera from public MahaRERA filings (AskRera is independent of MahaRERA). File as_of column = 2026-11-14; page states 15 Nov 2026. Registry fields treated as verified-as-of-snapshot; spot-check against the MahaRERA portal manually.'),
('osm',
 'OpenStreetMap',
 'osm',
 'https://www.openstreetmap.org/copyright',
 'ODbL 1.0',
 '© OpenStreetMap contributors',
 'indicative',
 'Used for named-building matching, boundaries and infrastructure. ODbL share-alike applies to derived databases.'),
('openfreemap_tiles',
 'OpenFreeMap vector tiles',
 'other',
 'https://openfreemap.org/',
 'Free; data ODbL (OpenStreetMap), OpenMapTiles schema',
 '© OpenMapTiles © OpenStreetMap contributors',
 'indicative',
 'Base map tiles only; not a source of project facts.'),
('admin_entry',
 'Admin entry (with evidence)',
 'admin_entry',
 NULL, NULL, NULL,
 'verified',
 'Values entered or confirmed by an editor/admin. Evidence reference required in field_provenance.source_ref.');

-- Region
INSERT INTO geo_areas (parent_id, level, name, slug, is_published, sort_order)
VALUES (NULL, 'region', 'Mumbai Metropolitan Region', 'mmr', 1, 1);
SET @mmr = LAST_INSERT_ID();

-- Districts (MMR scope incl. Raigad MMR talukas, per owner decision 2026-11-16)
INSERT INTO geo_areas (parent_id, level, name, slug, aliases_json, is_published, sort_order) VALUES
(@mmr, 'district', 'Mumbai City',     'mumbai-city',     '["Mumbai City"]', 1, 1),
(@mmr, 'district', 'Mumbai Suburban', 'mumbai-suburban', '["Mumbai Suburban"]', 1, 2),
(@mmr, 'district', 'Thane',           'thane',           '["Thane"]', 1, 3),
(@mmr, 'district', 'Palghar',         'palghar',         '["Palghar"]', 1, 4),
(@mmr, 'district', 'Raigad',          'raigad',          '["Raigad","Raigarh"]', 1, 5);

-- Market zone spanning Thane + Raigad (membership/pincodes populated by the Phase 2 importer)
INSERT INTO geo_areas (parent_id, level, name, slug, is_published, sort_order)
VALUES (@mmr, 'market_zone', 'Navi Mumbai', 'navi-mumbai', 1, 10);

-- Raw district strings as they appear in the registry file
INSERT INTO geo_raw_mappings (raw_district, raw_taluka, area_id)
SELECT 'Mumbai City', '', id FROM geo_areas WHERE slug = 'mumbai-city' AND level = 'district'
UNION ALL SELECT 'Mumbai Suburban', '', id FROM geo_areas WHERE slug = 'mumbai-suburban' AND level = 'district'
UNION ALL SELECT 'Thane', '', id FROM geo_areas WHERE slug = 'thane' AND level = 'district'
UNION ALL SELECT 'Palghar', '', id FROM geo_areas WHERE slug = 'palghar' AND level = 'district'
UNION ALL SELECT 'Raigarh', '', id FROM geo_areas WHERE slug = 'raigad' AND level = 'district'
UNION ALL SELECT 'Raigad', '', id FROM geo_areas WHERE slug = 'raigad' AND level = 'district';
