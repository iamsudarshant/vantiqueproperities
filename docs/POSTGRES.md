# PostgreSQL in VPapp

Since 2026-12-26 the app runs on **PostgreSQL 17**. Until then it ran on MySQL/MariaDB (XAMPP); the
MySQL-era migrations are kept, read-only, in `db/legacy-mysql/`.

## How the port works

The queries were written in MySQL dialect. Instead of rewriting ~800 SQL statements, two layers keep them
working:

1. **`apps/web/src/lib/pg-compat.ts`** — a `pg` driver with the mysql2 API the code already used
   (`pool.query`, `conn.execute`, `getConnection`, `beginTransaction`, `[rows, fields]`, `insertId`,
   `affectedRows`). It translates MySQL dialect at run time:

   | MySQL | PostgreSQL |
   |---|---|
   | `?` placeholders (arrays expand, arrays of arrays become row tuples) | `$1 … $n` |
   | `` `ident` ``, `"string"` | `"ident"`, `'string'` |
   | `INSERT IGNORE` | `ON CONFLICT DO NOTHING` |
   | `ON DUPLICATE KEY UPDATE c = VALUES(c)` | `ON CONFLICT (<unique key>) DO UPDATE SET c = EXCLUDED.c` |
   | `GROUP_CONCAT(x ORDER BY y SEPARATOR ', ')` | `string_agg(…)` |
   | `INTERVAL ? DAY`, `TIMESTAMPDIFF(MINUTE, …)` | `(? * INTERVAL '1 day')`, `timestampdiff('MINUTE', …)` |
   | `LIKE` (case-insensitive `_ci` collation) | `ILIKE` |
   | `REGEXP`, `<=>`, `NOW()`, `CAST(x AS UNSIGNED)` | `~*`, `IS NOT DISTINCT FROM`, `utc_timestamp()`, `CAST(x AS bigint)` |
   | `JSON_VALUE / JSON_EXTRACT / JSON_UNQUOTE` | jsonpath functions |

   Results keep mysql2's conventions: DATE/DATETIME as `'YYYY-MM-DD HH:MM:SS'` strings (UTC), booleans as
   `1`/`0`, counts as numbers, DECIMAL as strings. Errors keep MySQL codes (`ER_DUP_ENTRY`, …) with the
   PostgreSQL SQLSTATE in `pgCode`.

   The upsert target is the table's unique key whose columns are all in the INSERT. If several match, the
   query fails with a clear message: add a hint, e.g. `/*conflict: project_id, kind*/`.

2. **`db/migrations/000_mysql_compat.sql`** — PostgreSQL functions for MySQL functions with no twin:
   `utc_timestamp()`, `curdate()`, `date_format()`, `IF()`, `IFNULL()`, `FIELD()`, `FIND_IN_SET()`,
   `timestampdiff()`, `date_sub/date_add`, `SUM(boolean)`, `round(double, n)`, `sha2()`, `vp_distance_m()`
   (replaces `ST_Distance_Sphere`) and the `updated_at` trigger.

## Schema

- `db/migrations/001_baseline.sql` was generated from the MySQL schema by
  `apps/web/scripts/pg/mysql-schema-to-pg.mjs`: ENUM → `varchar` + CHECK, TINYINT → `smallint` (values stay
  0/1), DATETIME → `timestamp(0)` in UTC, JSON → `text` (the app parses it), AUTO_INCREMENT → identity,
  `ON UPDATE CURRENT_TIMESTAMP` → BEFORE UPDATE trigger. Foreign keys are `DEFERRABLE` so bulk restores can
  run in one transaction.
- **No PostGIS.** Geometry is GeoJSON text plus plain columns: `geo_boundaries.boundary` + bbox,
  `infra_features.geom` + `gtype`, `lng`/`lat` (points) + bbox, `project_locations.lng/lat`.
  Distances use `vp_distance_m()`; point-in-polygon is checked in JS after a bbox pre-filter.

## Writing new code

- New SQL may be plain PostgreSQL. The adapter leaves valid PostgreSQL alone, with two exceptions:
  `?` is always a placeholder (don't use the jsonb `?` operator; use `jsonb_exists()`), and `LIKE` always
  becomes `ILIKE`.
- Things the adapter cannot fix, and which PostgreSQL rejects or treats differently:
  - Every selected non-aggregated column must be in GROUP BY (or grouped by the table's primary key).
  - `UPDATE a JOIN b … SET` → `UPDATE a SET … FROM b WHERE …`. `DELETE a FROM a JOIN b` → `DELETE FROM a USING b WHERE …`.
  - `WHERE flag` on a smallint column → `WHERE flag = 1`.
  - Integer `/` integer truncates; cast one side to `numeric`.
  - Text `=` is case-sensitive; normalise emails and other typed identifiers with `lower()`.
  - NULLs sort last in ASC order (first in MySQL); add `NULLS FIRST` where it matters.
- Change the schema only with a **new numbered migration** in `db/migrations/` (e.g. `002_add_x.sql`).
  Each migration runs in a transaction (`npm run db:migrate`). Never edit an applied migration.

## Commands (apps/web)

| Command | What it does |
|---|---|
| `npm run db:local` | Local PostgreSQL 17 on 127.0.0.1:5433 (no Docker; keep it running in its own terminal) |
| `npm run db:migrate` | Apply pending migrations to `DATABASE_URL` |
| `npm run db:reset-local -- <url>` | Empty a **local** database (refuses other hosts) |
| `npm run db:copy-from-mysql -- <mysql-url> <postgres-url>` | One-time MySQL → PostgreSQL data copy (`--out file.sql` writes a file instead) |
| `npm run db:backup` / `npm run db:restore` | Logical backup / restore in pure Node (no pg_dump needed) |
