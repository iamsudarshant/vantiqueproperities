-- 006_infra_layers.sql
-- Infrastructure layer definitions and the Wikidata source (CC0). Features are loaded by `npm run geo:infra`.

INSERT INTO sources (code, name, kind, url, licence, attribution, default_confidence, notes) VALUES
('wikidata', 'Wikidata', 'other', 'https://www.wikidata.org/', 'CC0 1.0', 'Wikidata (CC0)', 'indicative',
 'Station / airport coordinates and status. Community-maintained; treated as indicative.');

INSERT INTO infra_layers (code, label, style_json, source_id, is_published)
SELECT 'metro_station', 'Metro stations', '{"color":"#7b2cbf"}', id, 1 FROM sources WHERE code = 'wikidata'
UNION ALL SELECT 'rail_station', 'Suburban & railway stations', '{"color":"#c2410c"}', id, 1 FROM sources WHERE code = 'wikidata'
UNION ALL SELECT 'airport', 'Airports', '{"color":"#0369a1"}', id, 1 FROM sources WHERE code = 'wikidata';
