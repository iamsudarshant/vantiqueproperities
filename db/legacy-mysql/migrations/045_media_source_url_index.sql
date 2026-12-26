-- 045: media imports de-duplicate by the file's source URL (scripts/mpe-media.ts).
CREATE INDEX ix_ma_source_url ON media_assets (source_url(255));
