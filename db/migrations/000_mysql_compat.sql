-- 000_mysql_compat.sql — MySQL-compatible SQL functions for PostgreSQL.
--
-- The application was first written for MySQL/MariaDB. These functions let the existing
-- queries run unchanged on PostgreSQL, so the code and the schema stay readable.
-- They contain no data and are safe to re-run (CREATE OR REPLACE).
-- Needs no superuser and no extensions. Every function lives in the current schema.
--
-- Clock: all timestamps are stored as UTC "timestamp without time zone", as in MySQL with
-- time_zone = '+00:00'.

-- ---------------------------------------------------------------------------------------
-- Time
-- ---------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION utc_timestamp() RETURNS timestamp(0)
  LANGUAGE sql STABLE PARALLEL SAFE AS $$ SELECT (now() AT TIME ZONE 'UTC')::timestamp(0) $$;

CREATE OR REPLACE FUNCTION utc_date() RETURNS date
  LANGUAGE sql STABLE PARALLEL SAFE AS $$ SELECT (now() AT TIME ZONE 'UTC')::date $$;

CREATE OR REPLACE FUNCTION curdate() RETURNS date
  LANGUAGE sql STABLE PARALLEL SAFE AS $$ SELECT (now() AT TIME ZONE 'UTC')::date $$;

CREATE OR REPLACE FUNCTION date_sub(timestamp, interval) RETURNS timestamp(0)
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT ($1 - $2)::timestamp(0) $$;
CREATE OR REPLACE FUNCTION date_add(timestamp, interval) RETURNS timestamp(0)
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT ($1 + $2)::timestamp(0) $$;
CREATE OR REPLACE FUNCTION date_sub(date, interval) RETURNS date
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT ($1 - $2)::date $$;
CREATE OR REPLACE FUNCTION date_add(date, interval) RETURNS date
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT ($1 + $2)::date $$;

CREATE OR REPLACE FUNCTION year(timestamp) RETURNS integer
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT EXTRACT(YEAR FROM $1)::integer $$;
CREATE OR REPLACE FUNCTION month(timestamp) RETURNS integer
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT EXTRACT(MONTH FROM $1)::integer $$;

-- TIMESTAMPDIFF(UNIT, a, b): the SQL adapter rewrites the bare unit keyword into a string.
CREATE OR REPLACE FUNCTION timestampdiff(unit text, a timestamp, b timestamp) RETURNS bigint
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE upper(unit)
    WHEN 'SECOND' THEN trunc(EXTRACT(EPOCH FROM (b - a)))
    WHEN 'MINUTE' THEN trunc(EXTRACT(EPOCH FROM (b - a)) / 60)
    WHEN 'HOUR'   THEN trunc(EXTRACT(EPOCH FROM (b - a)) / 3600)
    WHEN 'DAY'    THEN trunc(EXTRACT(EPOCH FROM (b - a)) / 86400)
    WHEN 'WEEK'   THEN trunc(EXTRACT(EPOCH FROM (b - a)) / 604800)
    WHEN 'MONTH'  THEN (EXTRACT(YEAR FROM age(b, a)) * 12 + EXTRACT(MONTH FROM age(b, a)))
    WHEN 'YEAR'   THEN EXTRACT(YEAR FROM age(b, a))
  END::bigint $$;

-- DATE_FORMAT(ts, '%Y-%m-%d …'): MySQL format specifiers mapped onto to_char.
CREATE OR REPLACE FUNCTION date_format(ts timestamp, fmt text) RETURNS text
  LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  out text := '';
  i int := 1;
  c text;
  n int := length(fmt);
BEGIN
  IF ts IS NULL OR fmt IS NULL THEN RETURN NULL; END IF;
  WHILE i <= n LOOP
    c := substr(fmt, i, 1);
    IF c = '%' AND i < n THEN
      i := i + 1;
      c := substr(fmt, i, 1);
      out := out || CASE c
        WHEN 'Y' THEN to_char(ts, 'YYYY')
        WHEN 'y' THEN to_char(ts, 'YY')
        WHEN 'm' THEN to_char(ts, 'MM')
        WHEN 'c' THEN to_char(ts, 'FMMM')
        WHEN 'd' THEN to_char(ts, 'DD')
        WHEN 'e' THEN to_char(ts, 'FMDD')
        WHEN 'H' THEN to_char(ts, 'HH24')
        WHEN 'k' THEN to_char(ts, 'FMHH24')
        WHEN 'h' THEN to_char(ts, 'HH12')
        WHEN 'I' THEN to_char(ts, 'HH12')
        WHEN 'l' THEN to_char(ts, 'FMHH12')
        WHEN 'i' THEN to_char(ts, 'MI')
        WHEN 's' THEN to_char(ts, 'SS')
        WHEN 'S' THEN to_char(ts, 'SS')
        WHEN 'f' THEN to_char(ts, 'US')
        WHEN 'p' THEN to_char(ts, 'AM')
        WHEN 'M' THEN to_char(ts, 'FMMonth')
        WHEN 'b' THEN to_char(ts, 'Mon')
        WHEN 'W' THEN to_char(ts, 'FMDay')
        WHEN 'a' THEN to_char(ts, 'Dy')
        WHEN 'j' THEN to_char(ts, 'DDD')
        WHEN 'T' THEN to_char(ts, 'HH24:MI:SS')
        WHEN 'v' THEN to_char(ts, 'IW')
        WHEN 'x' THEN to_char(ts, 'IYYY')
        WHEN 'u' THEN to_char(ts, 'IW')
        WHEN '%' THEN '%'
        ELSE c
      END;
    ELSE
      out := out || c;
    END IF;
    i := i + 1;
  END LOOP;
  RETURN out;
END $$;
CREATE OR REPLACE FUNCTION date_format(d date, fmt text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT date_format(d::timestamp, fmt) $$;
CREATE OR REPLACE FUNCTION date_format(d text, fmt text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT date_format(d::timestamp, fmt) $$;

-- ---------------------------------------------------------------------------------------
-- Control flow and comparison
-- ---------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION "if"(boolean, anycompatible, anycompatible) RETURNS anycompatible
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT CASE WHEN $1 THEN $2 ELSE $3 END $$;
CREATE OR REPLACE FUNCTION "if"(bigint, anycompatible, anycompatible) RETURNS anycompatible
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT CASE WHEN $1 <> 0 THEN $2 ELSE $3 END $$;
-- Text condition (also what an untyped `IF(?, …)` parameter resolves to): MySQL reads the leading number, so
-- '1' / '2.5' are true and '0', '', 'abc' and NULL are false.
CREATE OR REPLACE FUNCTION "if"(text, anycompatible, anycompatible) RETURNS anycompatible
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN COALESCE(CAST(substring($1 FROM '^\s*([-+]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][-+]?[0-9]+)?)') AS double precision), 0) <> 0
              THEN $2 ELSE $3 END $$;

CREATE OR REPLACE FUNCTION ifnull(anycompatible, anycompatible) RETURNS anycompatible
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT COALESCE($1, $2) $$;

-- FIELD(x, a, b, c) → 1-based position, 0 if absent (used in ORDER BY).
CREATE OR REPLACE FUNCTION field(anycompatible, VARIADIC anycompatiblearray) RETURNS integer
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT COALESCE(array_position($2, $1), 0) $$;

CREATE OR REPLACE FUNCTION find_in_set(text, text) RETURNS integer
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT COALESCE(array_position(string_to_array($2, ','), $1), 0) $$;

-- ---------------------------------------------------------------------------------------
-- Strings and numbers
-- ---------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION substring_index(str text, delim text, cnt integer) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN cnt > 0 THEN array_to_string((string_to_array(str, delim))[1:cnt], delim)
    WHEN cnt < 0 THEN array_to_string((string_to_array(str, delim))[
      greatest(array_length(string_to_array(str, delim), 1) + cnt + 1, 1):], delim)
    ELSE '' END $$;

CREATE OR REPLACE FUNCTION unhex(text) RETURNS bytea
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT decode($1, 'hex') $$;
CREATE OR REPLACE FUNCTION hex(bytea) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT upper(encode($1, 'hex')) $$;

CREATE OR REPLACE FUNCTION rand() RETURNS double precision
  LANGUAGE sql VOLATILE PARALLEL SAFE AS $$ SELECT random() $$;

-- ROUND(double, n) exists in MySQL; PostgreSQL only has round(numeric, n).
CREATE OR REPLACE FUNCTION round(double precision, integer) RETURNS double precision
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT round($1::numeric, $2)::double precision $$;

-- SUM(condition) / AVG(condition): MySQL treats booleans as 0/1.
CREATE OR REPLACE FUNCTION vp_bool_sum_sf(bigint, boolean) RETURNS bigint
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT $1 + CASE WHEN $2 THEN 1 ELSE 0 END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE p.proname = 'sum' AND n.nspname = current_schema()
                   AND p.proargtypes::text = 'boolean'::regtype::oid::text) THEN
    CREATE AGGREGATE sum(boolean) (sfunc = vp_bool_sum_sf, stype = bigint, initcond = '0');
  END IF;
END $$;

-- MAX(condition) / MIN(condition): 1/0 like MySQL (NULL when every input is NULL).
CREATE OR REPLACE FUNCTION vp_bool_max_sf(integer, boolean) RETURNS integer
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT GREATEST($1, $2::int) $$;
CREATE OR REPLACE FUNCTION vp_bool_min_sf(integer, boolean) RETURNS integer
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT LEAST($1, $2::int) $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE p.proname = 'max' AND n.nspname = current_schema()
                   AND p.proargtypes::text = 'boolean'::regtype::oid::text) THEN
    CREATE AGGREGATE max(boolean) (sfunc = vp_bool_max_sf, stype = integer);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE p.proname = 'min' AND n.nspname = current_schema()
                   AND p.proargtypes::text = 'boolean'::regtype::oid::text) THEN
    CREATE AGGREGATE min(boolean) (sfunc = vp_bool_min_sf, stype = integer);
  END IF;
END $$;

-- ---------------------------------------------------------------------------------------
-- Geo helpers (no PostGIS needed). Distances in metres on a sphere, like ST_Distance_Sphere.
-- ---------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION vp_distance_m(lat1 double precision, lng1 double precision,
                                         lat2 double precision, lng2 double precision)
  RETURNS double precision LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT 6370986 * 2 * asin(sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2) +
    cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2))) $$;

-- ---------------------------------------------------------------------------------------
-- updated_at maintenance (MySQL "ON UPDATE CURRENT_TIMESTAMP").
-- Touches updated_at only when the row changed and the statement did not set it itself.
-- ---------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION vp_touch_updated_at() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW IS DISTINCT FROM OLD AND NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at THEN
    NEW.updated_at := utc_timestamp();
  END IF;
  RETURN NEW;
END $$;

-- SHA2(text, 256) as hex (MySQL sha2). Immutable on a UTF8 database; used by a generated column.
CREATE OR REPLACE FUNCTION sha2(t text, bits integer DEFAULT 256) RETURNS varchar(64)
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT encode(sha256(convert_to(t, 'UTF8')), 'hex') $$;

-- GET_LOCK(name, timeout_s) / RELEASE_LOCK(name): MySQL named, session-level, re-entrant locks on top of
-- session advisory locks. GET_LOCK returns 1 when acquired, 0 on timeout (a negative timeout waits forever).
-- RELEASE_LOCK returns 1 when this session held the lock, else 0. Use them on one dedicated connection.
CREATE OR REPLACE FUNCTION get_lock(lock_name text, timeout_s numeric) RETURNS integer
  LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  k bigint := hashtextextended(lock_name, 0);
  deadline timestamptz := clock_timestamp() + make_interval(secs => greatest(coalesce(timeout_s, 0), 0)::double precision);
BEGIN
  LOOP
    IF pg_try_advisory_lock(k) THEN RETURN 1; END IF;
    IF timeout_s >= 0 AND clock_timestamp() >= deadline THEN RETURN 0; END IF;
    PERFORM pg_sleep(0.01);
  END LOOP;
END $$;
CREATE OR REPLACE FUNCTION release_lock(lock_name text) RETURNS integer
  LANGUAGE sql VOLATILE AS $$ SELECT CASE WHEN pg_advisory_unlock(hashtextextended(lock_name, 0)) THEN 1 ELSE 0 END $$;
