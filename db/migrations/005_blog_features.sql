-- Blog features (2026-12-30): category, tags, search snippet, featured flag and an aggregate view count
-- (no visitor data is stored). Edited in Admin -> Blog.
ALTER TABLE blog_posts
  ADD COLUMN category varchar(60),
  ADD COLUMN tags varchar(300),
  ADD COLUMN meta_title varchar(200),
  ADD COLUMN meta_description varchar(320),
  ADD COLUMN is_featured smallint NOT NULL DEFAULT 0,
  ADD COLUMN view_count bigint NOT NULL DEFAULT 0;
CREATE INDEX blog_posts__ix_public ON blog_posts (status, published_at DESC);
