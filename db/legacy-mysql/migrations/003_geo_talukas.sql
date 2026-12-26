-- 003_geo_talukas.sql
-- Canonical taluka / ward areas for the MMR scope, and mappings from the raw strings used in
-- the MahaRERA filings (as published by AskRera) to those areas.
-- Raw strings that cannot be mapped confidently map to the district only (taluka left NULL).

-- Helper: district ids
SET @d_city   = (SELECT id FROM geo_areas WHERE level='district' AND slug='mumbai-city');
SET @d_sub    = (SELECT id FROM geo_areas WHERE level='district' AND slug='mumbai-suburban');
SET @d_thane  = (SELECT id FROM geo_areas WHERE level='district' AND slug='thane');
SET @d_pal    = (SELECT id FROM geo_areas WHERE level='district' AND slug='palghar');
SET @d_raigad = (SELECT id FROM geo_areas WHERE level='district' AND slug='raigad');
SET @nm       = (SELECT id FROM geo_areas WHERE level='market_zone' AND slug='navi-mumbai');

-- Mumbai City: BMC ward groups as filed
INSERT INTO geo_areas (parent_id, level, name, slug, is_published, sort_order) VALUES
(@d_city, 'ward', 'Wards A, B, C, D', 'wards-a-b-c-d', 1, 1),
(@d_city, 'ward', 'Ward E',           'ward-e',        1, 2),
(@d_city, 'ward', 'Ward F/North',     'ward-f-north',  1, 3),
(@d_city, 'ward', 'Ward F/South',     'ward-f-south',  1, 4),
(@d_city, 'ward', 'Ward G/North',     'ward-g-north',  1, 5),
(@d_city, 'ward', 'Ward G/South',     'ward-g-south',  1, 6);

-- Mumbai Suburban: the three revenue talukas
INSERT INTO geo_areas (parent_id, level, name, slug, is_published, sort_order) VALUES
(@d_sub, 'taluka', 'Andheri',  'andheri',  1, 1),
(@d_sub, 'taluka', 'Borivali', 'borivali', 1, 2),
(@d_sub, 'taluka', 'Kurla',    'kurla',    1, 3);

-- Thane district talukas (+ 'Chavindra' kept as filed; not a standard taluka name)
INSERT INTO geo_areas (parent_id, level, name, slug, is_published, sort_order) VALUES
(@d_thane, 'taluka', 'Thane',      'thane',      1, 1),
(@d_thane, 'taluka', 'Kalyan',     'kalyan',     1, 2),
(@d_thane, 'taluka', 'Ambarnath',  'ambarnath',  1, 3),
(@d_thane, 'taluka', 'Ulhasnagar', 'ulhasnagar', 1, 4),
(@d_thane, 'taluka', 'Bhiwandi',   'bhiwandi',   1, 5),
(@d_thane, 'taluka', 'Shahapur',   'shahapur',   1, 6),
(@d_thane, 'taluka', 'Murbad',     'murbad',     1, 7),
(@d_thane, 'taluka', 'Chavindra (as filed)', 'chavindra', 1, 8);

-- Palghar district talukas
INSERT INTO geo_areas (parent_id, level, name, slug, is_published, sort_order) VALUES
(@d_pal, 'taluka', 'Vasai',     'vasai',     1, 1),
(@d_pal, 'taluka', 'Palghar',   'palghar',   1, 2),
(@d_pal, 'taluka', 'Dahanu',    'dahanu',    1, 3),
(@d_pal, 'taluka', 'Vada',      'vada',      1, 4),
(@d_pal, 'taluka', 'Jawhar',    'jawhar',    1, 5),
(@d_pal, 'taluka', 'Talasari',  'talasari',  1, 6),
(@d_pal, 'taluka', 'Vikramgad', 'vikramgad', 1, 7),
(@d_pal, 'taluka', 'Mokhada',   'mokhada',   1, 8);

-- Raigad: MMR talukas only
INSERT INTO geo_areas (parent_id, level, name, slug, is_published, sort_order) VALUES
(@d_raigad, 'taluka', 'Panvel',   'panvel',   1, 1),
(@d_raigad, 'taluka', 'Uran',     'uran',     1, 2),
(@d_raigad, 'taluka', 'Karjat',   'karjat',   1, 3),
(@d_raigad, 'taluka', 'Khalapur', 'khalapur', 1, 4),
(@d_raigad, 'taluka', 'Pen',      'pen',      1, 5),
(@d_raigad, 'taluka', 'Alibag',   'alibag',   1, 6);

-- Raw (district, taluka) strings -> area. Exact strings as they appear in the file.
INSERT INTO geo_raw_mappings (raw_district, raw_taluka, area_id)
SELECT 'Mumbai City', t.raw, a.id FROM (
  SELECT 'Ward ABCD' raw, 'wards-a-b-c-d' slug UNION ALL SELECT 'Ward E','ward-e'
  UNION ALL SELECT 'Ward FNorth','ward-f-north' UNION ALL SELECT 'Ward FSouth','ward-f-south'
  UNION ALL SELECT 'Ward GNorth','ward-g-north' UNION ALL SELECT 'Ward GSouth','ward-g-south'
) t JOIN geo_areas a ON a.parent_id = @d_city AND a.slug = t.slug;

-- Mumbai Suburban: talukas + City Survey Office (CTSO) variants mapped to the revenue taluka
-- that contains them (Andheri: Bandra, Vile Parle; Borivali: Malad, Goregaon; Kurla: Chembur,
-- Ghatkopar, Mulund).
INSERT INTO geo_raw_mappings (raw_district, raw_taluka, area_id)
SELECT 'Mumbai Suburban', t.raw, a.id FROM (
  SELECT 'Andheri' raw, 'andheri' slug UNION ALL SELECT 'Borivali','borivali' UNION ALL SELECT 'Kurla','kurla'
  UNION ALL SELECT 'CTSO Andheri','andheri' UNION ALL SELECT 'CTSO Bandra','andheri'
  UNION ALL SELECT 'CTSO Vile-Parle','andheri' UNION ALL SELECT 'Bandra Reclamation','andheri'
  UNION ALL SELECT 'CTSO Borivali','borivali' UNION ALL SELECT 'CTSO Malad','borivali'
  UNION ALL SELECT 'CTSO Goregaon','borivali'
  UNION ALL SELECT 'CTSO Kurla','kurla' UNION ALL SELECT 'CTSO Chembur','kurla'
  UNION ALL SELECT 'CTSO Ghatkopar','kurla' UNION ALL SELECT 'CTSO Mulund','kurla'
) t JOIN geo_areas a ON a.parent_id = @d_sub AND a.slug = t.slug;

INSERT INTO geo_raw_mappings (raw_district, raw_taluka, area_id)
SELECT 'Thane', t.raw, a.id FROM (
  SELECT 'Thane' raw, 'thane' slug UNION ALL SELECT 'CTSO Thane','thane'
  UNION ALL SELECT 'Kalyan','kalyan' UNION ALL SELECT 'Ambarnath','ambarnath'
  UNION ALL SELECT 'Ulhasnagar','ulhasnagar' UNION ALL SELECT 'Bhiwandi','bhiwandi'
  UNION ALL SELECT 'Shahapur','shahapur' UNION ALL SELECT 'Murbad','murbad'
  UNION ALL SELECT 'Chavindra','chavindra'
) t JOIN geo_areas a ON a.parent_id = @d_thane AND a.slug = t.slug;

INSERT INTO geo_raw_mappings (raw_district, raw_taluka, area_id)
SELECT 'Palghar', t.raw, a.id FROM (
  SELECT 'Vasai' raw, 'vasai' slug UNION ALL SELECT 'Palghar','palghar' UNION ALL SELECT 'Dahanu','dahanu'
  UNION ALL SELECT 'Vada','vada' UNION ALL SELECT 'Jawhar','jawhar' UNION ALL SELECT 'Talasari','talasari'
  UNION ALL SELECT 'Vikramgad','vikramgad' UNION ALL SELECT 'Mokhada','mokhada'
) t JOIN geo_areas a ON a.parent_id = @d_pal AND a.slug = t.slug;

INSERT INTO geo_raw_mappings (raw_district, raw_taluka, area_id)
SELECT 'Raigarh', t.raw, a.id FROM (
  SELECT 'Panvel' raw, 'panvel' slug UNION ALL SELECT 'Uran','uran' UNION ALL SELECT 'Karjat','karjat'
  UNION ALL SELECT 'Khalapur','khalapur' UNION ALL SELECT 'Pen','pen' UNION ALL SELECT 'Alibag','alibag'
) t JOIN geo_areas a ON a.parent_id = @d_raigad AND a.slug = t.slug;

-- Navi Mumbai market-zone membership (talukas that contain Navi Mumbai nodes)
INSERT INTO geo_area_links (zone_id, member_id)
SELECT @nm, id FROM geo_areas WHERE (parent_id = @d_thane AND slug = 'thane')
   OR (parent_id = @d_raigad AND slug IN ('panvel','uran'));

-- Pincode rule for the Navi Mumbai zone. INDICATIVE: a curated rule, admin-editable.
-- 4007xx = Navi Mumbai post offices (Thane side + Uran/Dronagiri); 400614 = CBD Belapur;
-- 4102xx listed = CIDCO nodes in Panvel taluka (Kharghar, Kamothe, Kalamboli, Taloja, Ulwe, New Panvel).
CREATE TABLE navi_mumbai_pincode_rules (
  pincode CHAR(6) PRIMARY KEY,
  note    VARCHAR(200) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO navi_mumbai_pincode_rules (pincode, note) VALUES
('400614','CBD Belapur'),('400701','Navi Mumbai (Thane side)'),('400702','Uran / Dronagiri'),
('400703','Vashi'),('400704','Navi Mumbai'),('400705','Sanpada / Turbhe'),('400706','Nerul'),
('400707','Navi Mumbai'),('400708','Airoli'),('400709','Koparkhairane'),('400710','Ghansoli / Mahape'),
('410206','Panvel / Ulwe / New Panvel'),('410208','Taloja / Kalamboli area'),('410209','Kamothe area'),
('410210','Kharghar'),('410218','Kalamboli');
