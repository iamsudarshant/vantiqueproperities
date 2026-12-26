-- 007_highway_layer.sql
-- Highway / expressway line layer from OpenStreetMap (ODbL). Features are LineStrings loaded by
-- `npm run geo:highways`; they are excluded from "nearby" distance calculations (points only).
-- props_json holds per-feature attributes that have no column (e.g. road ref "NH48", OSM highway class,
-- member way ids of a merged line).

ALTER TABLE infra_features
  ADD COLUMN props_json LONGTEXT NULL CHECK (props_json IS NULL OR JSON_VALID(props_json)) AFTER source_ref;

INSERT INTO infra_layers (code, label, style_json, source_id, is_published)
SELECT 'highway', 'Highways & expressways', '{"color":"#b45309","geometry":"line"}', id, 1 FROM sources WHERE code = 'osm';
