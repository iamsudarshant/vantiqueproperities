-- 044: provenance source for data taken from Mumbai Property Exchange (owner permission 2026-12-17; see 043).
INSERT INTO sources (code, name, kind, url, licence, attribution, robots_checked_at, default_confidence, notes)
VALUES ('portal_mpe', 'Mumbai Property Exchange', 'other', 'https://www.mumbaipropertyexchange.com/',
        'Owner permission attestation 2026-12-17', 'Mumbai Property Exchange', UTC_TIMESTAMP(), 'indicative',
        'Project pages read politely (robots.txt, >=10 s per request, stop on HTTP 429). Locations shown as indicative.')
ON DUPLICATE KEY UPDATE licence = VALUES(licence), attribution = VALUES(attribution), robots_checked_at = VALUES(robots_checked_at), notes = VALUES(notes);
