-- 030: Explore / map performance indexes (owner request 2026-11-18 "website loads very slow").
-- Additive only (no data changes). Measured on 22,674 projects (976 located):
--  * ix_projects_pub_loc      map pins (location_status <> 'pending') and the "located" filter, + lat/lng for the
--                             viewport (bbox) filter, so the map query no longer scans every published row.
--  * ix_projects_pub_taluka   taluka filter and the per-taluka counts of the filter panel.
--  * ix_projects_pub_pincode  the new Locality (PIN code area) filter and its option counts.
--  * ix_rera_snapshot         MAX(snapshot_as_of) shown on the explore page ("as of" date).
ALTER TABLE projects
  ADD INDEX IF NOT EXISTS ix_projects_pub_loc (is_published, location_status, lat, lng),
  ADD INDEX IF NOT EXISTS ix_projects_pub_taluka (is_published, taluka_id, derived_status),
  ADD INDEX IF NOT EXISTS ix_projects_pub_pincode (is_published, pincode);

ALTER TABLE rera_registrations
  ADD INDEX IF NOT EXISTS ix_rera_snapshot (snapshot_as_of);
