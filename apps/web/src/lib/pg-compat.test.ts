import { describe, expect, it } from "vitest";
import { createConnection, qualifyUpsertSet, translate } from "./pg-compat";

describe("translate (MySQL dialect → PostgreSQL)", () => {
  it("numbers placeholders and quotes identifiers", () => {
    const t = translate("SELECT `key`, name FROM t WHERE id = ? AND slug = ?", [1, "a"]);
    expect(t.text).toBe(`SELECT "key", name FROM t WHERE id = $1 AND slug = $2`);
    expect(t.values).toEqual([1, "a"]);
    expect(t.kind).toBe("select");
  });

  it("expands arrays and row tuples", () => {
    expect(translate("SELECT 1 FROM t WHERE id IN (?)", [[1, 2, 3]]).text).toBe("SELECT 1 FROM t WHERE id IN ($1, $2, $3)");
    const t = translate("INSERT INTO t (a, b) VALUES ?", [[[1, "x"], [2, "y"]]]);
    expect(t.text).toBe("INSERT INTO t (a, b) VALUES ($1, $2), ($3, $4)");
    expect(t.values).toEqual([1, "x", 2, "y"]);
  });

  it("leaves question marks inside strings alone and converts MySQL string escapes", () => {
    const t = translate(`SELECT 'is it?' a, "it's" b, 'x\\'y' c FROM t WHERE id = ?`, [5]);
    expect(t.text).toBe(`SELECT 'is it?' a, 'it''s' b, 'x''y' c FROM t WHERE id = $1`);
  });

  it("types a date parameter used in '? - INTERVAL n UNIT'", () => {
    expect(translate("SELECT 1 FROM t WHERE day > ? - INTERVAL 91 DAY AND d < ? + INTERVAL ? HOUR", ["2026-01-01", "2026-01-02", 3]).text).toBe(
      "SELECT 1 FROM t WHERE day > CAST($1 AS timestamp) - (CAST(91 AS numeric) * INTERVAL '1 day') AND d < CAST($2 AS timestamp) + (CAST($3 AS numeric) * INTERVAL '1 hour')",
    );
  });

  it("types an untyped '? IS NULL' parameter", () => {
    expect(translate("SELECT 1 FROM t WHERE (? IS NULL OR a = ?)", [null, null]).text).toBe(
      "SELECT 1 FROM t WHERE (CAST($1 AS text) IS NULL OR a = $2)",
    );
  });

  it("converts booleans and dates the way mysql2 did", () => {
    const t = translate("UPDATE t SET a = ?, b = ? WHERE id = ?", [true, new Date(Date.UTC(2026, 0, 2, 3, 4, 5)), 1]);
    expect(t.values).toEqual([1, "2026-01-02 03:04:05.000", 1]);
    expect(t.kind).toBe("update");
  });

  it("rewrites INSERT IGNORE and ON DUPLICATE KEY UPDATE", () => {
    const i = translate("INSERT IGNORE INTO tags (project_id, tag) VALUES (?, ?)", [1, "x"]);
    expect(i.ignore).toBe(true);
    expect(i.text).toBe("INSERT INTO tags (project_id, tag) VALUES ($1, $2)");
    expect(i.table).toBe("tags");
    const u = translate(
      "INSERT INTO s (`key`, v, n) VALUES (?, ?, 1) ON DUPLICATE KEY UPDATE v = VALUES(v), n = n + ?, updated_at = UTC_TIMESTAMP()",
      ["k", "v", 2],
    );
    expect(u.text).toBe(`INSERT INTO s ("key", v, n) VALUES ($1, $2, 1)`);
    expect(u.insertColumns).toEqual(["key", "v", "n"]);
    expect(u.upsertSet).toBe(`v = EXCLUDED."v", n = n + $3, updated_at = UTC_TIMESTAMP()`);
    expect(u.values).toEqual(["k", "v", 2]);
  });

  it("turns the \\b word boundary of a REGEXP parameter into PostgreSQL's \\y", () => {
    const t = translate("SELECT 1 FROM p WHERE p.name REGEXP ? AND p.slug = ? AND p.note NOT REGEXP ?", [String.raw`\b(malad|goregaon)\b`, String.raw`a\b`, String.raw`x\\b\b`]);
    expect(t.text).toBe("SELECT 1 FROM p WHERE p.name ~* $1 AND p.slug = $2 AND p.note !~* $3");
    expect(t.values).toEqual([String.raw`\y(malad|goregaon)\y`, String.raw`a\b`, String.raw`x\\b\y`]);
  });

  it("accepts a conflict hint", () => {
    const u = translate("INSERT INTO s (a, b) VALUES (?, ?) /*conflict: a*/ ON DUPLICATE KEY UPDATE b = VALUES(b)", [1, 2]);
    expect(u.conflictHint).toEqual(["a"]);
  });

  it("qualifies bare existing-row columns in the DO UPDATE SET body (MySQL ON DUPLICATE KEY semantics)", () => {
    const cols = new Set(["v", "n", "notes", "status", "text", "updated_at"]);
    expect(qualifyUpsertSet(`v = EXCLUDED."v", n = n + $3, updated_at = UTC_TIMESTAMP()`, "s", cols)).toBe(
      `v = EXCLUDED."v", n = "s"."n" + $3, updated_at = UTC_TIMESTAMP()`,
    );
    expect(qualifyUpsertSet(`notes = COALESCE(EXCLUDED."notes", notes), status = IF(status = 'n', CAST(v AS text), "status")`, "s", cols)).toBe(
      `notes = COALESCE(EXCLUDED."notes", "s"."notes"), status = IF("s"."status" = 'n', CAST("s"."v" AS text), "s"."status")`,
    );
    expect(qualifyUpsertSet(`n = 'n, v = n'`, "s", cols)).toBe(`n = 'n, v = n'`);
  });

  it("rewrites GROUP_CONCAT", () => {
    expect(translate("SELECT GROUP_CONCAT(r.rera_id ORDER BY r.registration_date SEPARATOR ', ') x FROM r").text).toBe(
      "SELECT string_agg(CAST(r.rera_id AS text), ', ' ORDER BY r.registration_date) x FROM r",
    );
    expect(translate("SELECT GROUP_CONCAT(p.name) x FROM p").text).toBe("SELECT string_agg(CAST(p.name AS text), ',') x FROM p");
    expect(translate("SELECT GROUP_CONCAT(DISTINCT di.name ORDER BY di.sort_order SEPARATOR ', ') x FROM di").text).toBe(
      "SELECT string_agg(DISTINCT CAST(di.name AS text), ', ' ORDER BY CAST(di.name AS text)) x FROM di",
    );
    expect(translate("SELECT GROUP_CONCAT(IF(p.name LIKE ?, p.id, NULL)) x FROM p", ["%a%"]).text).toBe(
      "SELECT string_agg(CAST(IF(p.name ILIKE $1, p.id, NULL) AS text), ',') x FROM p",
    );
  });

  it("rewrites intervals, TIMESTAMPDIFF, NOW and LIKE", () => {
    expect(translate("SELECT 1 FROM t WHERE c > UTC_TIMESTAMP() - INTERVAL ? DAY", [7]).text).toBe(
      "SELECT 1 FROM t WHERE c > UTC_TIMESTAMP() - (CAST($1 AS numeric) * INTERVAL '1 day')",
    );
    expect(translate("SELECT DATE_SUB(NOW(), INTERVAL 30 MINUTE)").text).toBe(
      "SELECT DATE_SUB(utc_timestamp(), (CAST(30 AS numeric) * INTERVAL '1 minute'))",
    );
    expect(translate("SELECT TIMESTAMPDIFF(MINUTE, a, b) FROM t").text).toBe("SELECT timestampdiff('MINUTE', a, b) FROM t");
    expect(translate("SELECT 1 FROM t WHERE a LIKE ? AND b NOT LIKE 'x%'", ["%y%"]).text).toBe(
      "SELECT 1 FROM t WHERE a ILIKE $1 AND b NOT ILIKE 'x%'",
    );
  });

  it("rewrites casts, null-safe equality, REGEXP and DUAL", () => {
    expect(translate("SELECT CAST(a AS UNSIGNED), CAST(b AS CHAR) FROM t").text).toBe("SELECT CAST(a AS bigint), CAST(b AS text) FROM t");
    expect(translate("SELECT 1 FROM t WHERE a <=> ?", [null]).text).toBe("SELECT 1 FROM t WHERE a  IS NOT DISTINCT FROM  $1");
    expect(translate("SELECT 1 FROM t WHERE a REGEXP '^x'").text).toBe("SELECT 1 FROM t WHERE a ~* '^x'");
    expect(translate("SELECT 1 FROM DUAL WHERE 1 = 1").text).toBe("SELECT 1 WHERE 1 = 1");
  });

  it("rewrites MySQL JSON functions to jsonpath", () => {
    expect(translate("SELECT 1 FROM a WHERE JSON_VALUE(diff_json, '$.reason') = ?", ["x"]).text).toBe(
      "SELECT 1 FROM a WHERE (jsonb_path_query_first(CAST(diff_json AS jsonb), CAST('$.reason' AS jsonpath)) #>> '{}') = $1",
    );
    expect(translate("SELECT JSON_UNQUOTE(JSON_EXTRACT(p, '$.a')) x FROM t").text).toBe(
      "SELECT (CAST(CAST(jsonb_path_query_first(CAST(p AS jsonb), CAST('$.a' AS jsonpath)) AS text) AS jsonb) #>> '{}') x FROM t",
    );
  });

  it("strips comments and rejects MySQL-only paging", () => {
    expect(translate("SELECT 1 -- what?\nFROM t /* why? */ WHERE a = ?", [1]).text).toBe("SELECT 1 \nFROM t  WHERE a = $1");
    expect(() => translate("SELECT 1 FROM t LIMIT 10, 20")).toThrow(/LIMIT/);
  });

  it("checks placeholder counts and plain-object parameters", () => {
    expect(() => translate("SELECT ?", [])).toThrow(/more placeholders/);
    expect(() => translate("SELECT 1", [1])).toThrow(/fewer placeholders/);
    expect(() => translate("SELECT ?", [{ a: 1 }])).toThrow(/plain object/);
  });
});

// Needs a database (any *_test database; only a session TEMP table is used, nothing is reset).
describe.skipIf(!process.env.TEST_DATABASE_URL)("createConnection", () => {
  it("INSERT on a single connection does not deadlock on the schema lookup", async () => {
    const c = await createConnection(process.env.TEST_DATABASE_URL!);
    try {
      await c.query("CREATE TEMP TABLE pgc_conn_t (id int GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, v text)");
      const [res] = await c.query<import("./pg-compat").ResultSetHeader>("INSERT INTO pgc_conn_t (v) VALUES (?)", ["a"]);
      expect(res.affectedRows).toBe(1);
    } finally {
      await c.end();
    }
  }, 15_000);
});

// Needs a migrated *_test database (000_mysql_compat.sql); read-only.
describe.skipIf(!process.env.TEST_DATABASE_URL)("000_mysql_compat aggregates", () => {
  it("MAX/MIN of a condition return 1/0 like MySQL, NULL when every input is NULL", async () => {
    const c = await createConnection(process.env.TEST_DATABASE_URL!);
    try {
      const [[r]] = await c.query<import("./pg-compat").RowDataPacket[]>(
        "SELECT MAX(v > 1) mx, MIN(v > 1) mn, MAX(v > 5) none, MAX(CAST(NULL AS boolean)) nul FROM (VALUES (1), (2), (NULL)) t(v)",
      );
      expect(r).toEqual({ mx: 1, mn: 0, none: 0, nul: null });
    } finally {
      await c.end();
    }
  }, 15_000);
});
