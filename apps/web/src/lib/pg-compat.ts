/**
 * PostgreSQL driver with a mysql2-compatible surface.
 *
 * The app was written against mysql2 (`pool.query`, `conn.execute`, `getConnection`, `[rows, fields]`,
 * `insertId`, `affectedRows`). This module keeps that API so call sites stay as they are, and translates
 * the MySQL dialect the queries use into PostgreSQL at run time:
 *
 *   ?  → $1..$n (arrays expand to lists; arrays of arrays to row tuples)   `ident` → "ident"
 *   "text" (MySQL string) → 'text'         INSERT IGNORE → ON CONFLICT DO NOTHING
 *   ON DUPLICATE KEY UPDATE … VALUES(c) → ON CONFLICT (<unique key>) DO UPDATE SET … EXCLUDED.c
 *   GROUP_CONCAT → string_agg              INTERVAL n UNIT → (n * INTERVAL '1 UNIT')
 *   TIMESTAMPDIFF(UNIT,…) → timestampdiff('UNIT',…)   LIKE → ILIKE (MySQL _ci collations)
 *   REGEXP → ~*   <=> → IS NOT DISTINCT FROM   NOW()/CURRENT_TIMESTAMP → utc_timestamp()
 *   CAST(x AS UNSIGNED|SIGNED|CHAR|DATETIME) → bigint/text/timestamp   FROM DUAL, index hints → removed
 *
 * MySQL functions without a PostgreSQL twin (IF, FIELD, DATE_FORMAT, UTC_TIMESTAMP, …) are defined in
 * db/migrations/000_mysql_compat.sql. Results keep mysql2's conventions: DATE/DATETIME as strings,
 * booleans as 1/0, BIGINT counts as numbers, DECIMAL as strings.
 *
 * New code may write PostgreSQL directly; the translation leaves valid PostgreSQL alone, except that
 * `?` is always a placeholder and LIKE always means ILIKE.
 * Not server-only: scripts and tests import it too.
 */
import pg from "pg";

// ---------------------------------------------------------------------------------------------
// Types compatible with the parts of mysql2/promise the app uses
// ---------------------------------------------------------------------------------------------
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface RowDataPacket { [column: string]: any }
export interface ResultSetHeader {
  insertId: number;
  affectedRows: number;
  changedRows: number;
  fieldCount: number;
  info: string;
  serverStatus: number;
  warningStatus: number;
}
export interface FieldPacket { name: string }
export type QueryResultType = RowDataPacket[] | RowDataPacket[][] | ResultSetHeader | ResultSetHeader[];
/** mysql2 name for the same union. */
export type QueryResult = QueryResultType;
export interface QueryOptions { sql: string; values?: unknown[] }

export interface Queryable {
  query<T extends QueryResultType = QueryResultType>(sql: string | QueryOptions, values?: unknown): Promise<[T, FieldPacket[]]>;
  execute<T extends QueryResultType = QueryResultType>(sql: string | QueryOptions, values?: unknown): Promise<[T, FieldPacket[]]>;
}
export interface PoolConnection extends Queryable {
  beginTransaction(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  release(): void;
  end(): Promise<void>;
}
export type Connection = PoolConnection;
export interface Pool extends Queryable {
  getConnection(): Promise<PoolConnection>;
  end(): Promise<void>;
  /** The underlying pg pool, for code that wants PostgreSQL directly. */
  readonly pg: pg.Pool;
}

/** mysql2-style error: `code` is the MySQL name (ER_DUP_ENTRY …), `pgCode` the PostgreSQL SQLSTATE. */
export class SqlError extends Error {
  code: string;
  errno: number;
  sqlState: string;
  pgCode: string;
  sqlMessage: string;
  sql?: string;
  constructor(e: pg.DatabaseError | Error, sql?: string) {
    super(SqlError.mysqlStyleMessage(e));
    this.name = "SqlError";
    const pgCode = (e as pg.DatabaseError).code ?? "";
    const [code, errno] = MYSQL_CODES[pgCode] ?? [pgCode || "ER_UNKNOWN", 0];
    this.code = code;
    this.errno = errno;
    this.sqlState = pgCode;
    this.pgCode = pgCode;
    this.sqlMessage = this.message;
    this.sql = sql;
    this.stack = e.stack;
  }

  /** Unique violations read like MySQL's ("Duplicate entry 'x' for key 'k'"); code and tests match on it. */
  static mysqlStyleMessage(e: pg.DatabaseError | Error): string {
    const d = e as pg.DatabaseError;
    if (d.code === "23505") {
      const val = /\)=\((.*)\) already exists/.exec(d.detail ?? "")?.[1] ?? "";
      return `Duplicate entry '${val}' for key '${d.constraint ?? ""}' (${e.message})`;
    }
    return e.message;
  }
}
const MYSQL_CODES: Record<string, [string, number]> = {
  "23505": ["ER_DUP_ENTRY", 1062],
  "23503": ["ER_NO_REFERENCED_ROW_2", 1452],
  "23502": ["ER_BAD_NULL_ERROR", 1048],
  "23514": ["ER_CHECK_CONSTRAINT_VIOLATED", 4025],
  "22001": ["ER_DATA_TOO_LONG", 1406],
  "22003": ["ER_WARN_DATA_OUT_OF_RANGE", 1264],
  "40P01": ["ER_LOCK_DEADLOCK", 1213],
  "40001": ["ER_LOCK_DEADLOCK", 1213],
  "55P03": ["ER_LOCK_WAIT_TIMEOUT", 1205],
  "42P01": ["ER_NO_SUCH_TABLE", 1146],
  "42703": ["ER_BAD_FIELD_ERROR", 1054],
  "53300": ["ER_CON_COUNT_ERROR", 1040],
};

// ---------------------------------------------------------------------------------------------
// Result parsing: keep mysql2 (dateStrings) conventions
// ---------------------------------------------------------------------------------------------
const types = pg.types;
types.setTypeParser(types.builtins.INT8, (v) => {
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : v;
});
types.setTypeParser(types.builtins.TIMESTAMP, (v) => v); // 'YYYY-MM-DD HH:MM:SS'
types.setTypeParser(types.builtins.TIMESTAMPTZ, (v) => v);
types.setTypeParser(types.builtins.DATE, (v) => v);
types.setTypeParser(types.builtins.BOOL, (v) => (v === "t" ? 1 : 0));
types.setTypeParser(types.builtins.FLOAT4, (v) => Number(v));
types.setTypeParser(types.builtins.FLOAT8, (v) => Number(v));
// NUMERIC stays a string, as mysql2 returns DECIMAL.

// ---------------------------------------------------------------------------------------------
// Translation
// ---------------------------------------------------------------------------------------------
export interface Translated {
  text: string;
  values: unknown[];
  kind: "select" | "insert" | "update" | "delete" | "other";
  table?: string;
  insertColumns?: string[];
  ignore: boolean;
  upsertSet?: string; // the DO UPDATE SET body, already translated
  conflictHint?: string[];
  hasReturning: boolean;
}

const LIT = "\u0001";
const IDENT = "\u0002";

function utcString(d: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}.${p(d.getUTCMilliseconds(), 3)}`;
}

function toParam(v: unknown): unknown {
  if (v === undefined) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "bigint") return v.toString();
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : utcString(v);
  if (v === null || typeof v !== "object" || Buffer.isBuffer(v) || v instanceof Uint8Array) return v;
  throw new Error("SQL parameter is a plain object; serialise it (JSON.stringify) before passing it");
}

/** Find the index of the ')' that closes the '(' at `open`. */
function closeParen(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === "(") depth++;
    else if (s[i] === ")" && --depth === 0) return i;
  }
  return -1;
}

/** Split on a keyword at paren depth 0 (case-insensitive, word-bounded). */
function topLevelIndex(s: string, re: RegExp): number {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (depth === 0) {
      re.lastIndex = i;
      const m = re.exec(s);
      if (m && m.index === i) return i;
    }
  }
  return -1;
}

function rewriteGroupConcat(s: string): string {
  const re = /\bGROUP_CONCAT\s*\(/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const open = m.index + m[0].length - 1;
    const close = closeParen(s, open);
    if (close < 0) break;
    let inner = s.slice(open + 1, close).trim();
    let distinct = "";
    const dm = /^DISTINCT\s+/i.exec(inner);
    if (dm) { distinct = "DISTINCT "; inner = inner.slice(dm[0].length); }
    let sep = "','";
    const si = topLevelIndex(inner, /\bSEPARATOR\s+/iy);
    if (si >= 0) { sep = inner.slice(si).replace(/^SEPARATOR\s+/i, "").trim(); inner = inner.slice(0, si).trim(); }
    let order = "";
    const oi = topLevelIndex(inner, /\bORDER\s+BY\s+/iy);
    if (oi >= 0) { order = inner.slice(oi).replace(/^ORDER\s+BY\s+/i, "").trim(); inner = inner.slice(0, oi).trim(); }
    const expr = `CAST(${inner} AS text)`;
    // PostgreSQL: with DISTINCT the ORDER BY must be the aggregated expression itself.
    const orderSql = order ? ` ORDER BY ${distinct ? expr + (/\bDESC\s*$/i.test(order) ? " DESC" : "") : order}` : "";
    const rep = `string_agg(${distinct}${expr}, ${sep}${orderSql})`;
    s = s.slice(0, m.index) + rep + s.slice(close + 1);
    re.lastIndex = m.index + rep.length;
  }
  return s;
}

/** Split a function's argument list on top-level commas. */
function splitArgs(inner: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === "," && depth === 0) { out.push(inner.slice(start, i).trim()); start = i + 1; }
  }
  out.push(inner.slice(start).trim());
  return out;
}

/** Rewrite every NAME( … ) call with `fn(args)`; innermost calls first so nesting works. */
function rewriteCall(s: string, name: string, fn: (args: string[]) => string): string {
  const re = new RegExp(`\\b${name}\\s*\\(`, "gi");
  for (let guard = 0; guard < 1000; guard++) {
    const starts = [...s.matchAll(re)].map((m) => m.index! + m[0].length - 1);
    if (!starts.length) return s;
    const open = starts[starts.length - 1]; // last occurrence = innermost or rightmost
    const close = closeParen(s, open);
    if (close < 0) return s;
    const begin = new RegExp(`\\b${name}\\s*$`, "i").exec(s.slice(0, open))!.index;
    s =s.slice(0, begin) + fn(splitArgs(s.slice(open + 1, close))) + s.slice(close + 1);
  }
  return s;
}

function rewriteJson(s: string): string {
  s = rewriteCall(s, "JSON_VALUE", ([doc, path]) => `(jsonb_path_query_first(CAST(${doc} AS jsonb), CAST(${path} AS jsonpath)) #>> '{}')`);
  s = rewriteCall(s, "JSON_EXTRACT", ([doc, path]) => `CAST(jsonb_path_query_first(CAST(${doc} AS jsonb), CAST(${path} AS jsonpath)) AS text)`);
  s = rewriteCall(s, "JSON_UNQUOTE", ([x]) => `(CAST(${x} AS jsonb) #>> '{}')`);
  return s;
}

/**
 * Translate one MySQL-dialect statement into PostgreSQL. Pure function (no I/O): ON DUPLICATE KEY
 * targets are resolved later by the executor, which knows the table's unique keys.
 */
export function translate(sql: string, rawValues: unknown = []): Translated {
  const values = rawValues === undefined || rawValues === null ? [] : Array.isArray(rawValues) ? rawValues : [rawValues];
  const literals: string[] = [];
  const idents: string[] = [];

  // 1. mask literals and identifiers so rewrites only touch SQL code
  let masked = "";
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      let content = "";
      for (; j < sql.length; j++) {
        const c = sql[j];
        if (c === "\\" && j + 1 < sql.length) {
          const nx = sql[j + 1];
          const map: Record<string, string> = { n: "\n", r: "\r", t: "\t", "0": "\0", Z: "\x1a", b: "\b" };
          if (nx === "%" || nx === "_") content += "\\" + nx; // LIKE escapes keep the backslash
          else content += map[nx] ?? nx;
          j++;
        } else if (c === ch && sql[j + 1] === ch) { content += ch; j++; }
        else if (c === ch) break;
        else content += c;
      }
      literals.push(content);
      masked += `${LIT}${literals.length - 1}${LIT}`;
      i = j;
    } else if (ch === "`") {
      const j = sql.indexOf("`", i + 1);
      idents.push(sql.slice(i + 1, j));
      masked += `${IDENT}${idents.length - 1}${IDENT}`;
      i = j;
    } else if (ch === "-" && sql[i + 1] === "-") {
      const j = sql.indexOf("\n", i);
      i = j < 0 ? sql.length : j - 1; // drop comment
    } else if (ch === "/" && sql[i + 1] === "*") {
      const j = sql.indexOf("*/", i + 2);
      const body = sql.slice(i + 2, j < 0 ? sql.length : j);
      const hint = /^\s*conflict:\s*([\w\s,]+)$/i.exec(body);
      if (hint) masked += `/*conflict:${hint[1]}*/`;
      i = j < 0 ? sql.length : j + 1;
    } else masked += ch;
  }

  // 2. dialect rewrites on code only
  let s = masked;
  let conflictHint: string[] | undefined;
  s = s.replace(/\/\*conflict:([\w\s,]+)\*\//i, (_m, cols: string) => {
    conflictHint = cols.split(",").map((c) => c.trim()).filter(Boolean);
    return "";
  });
  s = s.replace(/\s+FROM\s+DUAL\b/gi, "");
  s = s.replace(/\b(USE|FORCE|IGNORE)\s+INDEX\s*\([^)]*\)/gi, "");
  s = s.replace(/\bSTRAIGHT_JOIN\b/gi, "JOIN").replace(/\bSQL_NO_CACHE\b/gi, "");
  s = s.replace(/\bLOCK\s+IN\s+SHARE\s+MODE\b/gi, "FOR SHARE");
  s = s.replace(/\bNOW\s*\(\s*\)/gi, "utc_timestamp()");
  s = s.replace(/\bCURRENT_TIMESTAMP\b(\s*\(\s*\))?/gi, "utc_timestamp()");
  s = s.replace(/\bCURRENT_DATE\b(\s*\(\s*\))?/gi, "utc_date()");
  s = s.replace(
    /\bINTERVAL\s+(\?|-?\d+(?:\.\d+)?)\s+(MICROSECOND|SECOND|MINUTE|HOUR|DAY|WEEK|MONTH|QUARTER|YEAR)\b/gi,
    (_m, n: string, unit: string) => `(CAST(${n} AS numeric) * INTERVAL ${LIT}${literals.push(`1 ${unit.toLowerCase()}`) - 1}${LIT})`,
  );
  s = s.replace(
    /\bTIMESTAMPDIFF\s*\(\s*(SECOND|MINUTE|HOUR|DAY|WEEK|MONTH|YEAR)\s*,/gi,
    (_m, unit: string) => `timestampdiff(${LIT}${literals.push(unit.toUpperCase()) - 1}${LIT},`,
  );
  s = s.replace(/\bNOT\s+REGEXP\b/gi, "!~*").replace(/\b(REGEXP|RLIKE)\b/gi, "~*");
  s = s.replace(/\bLIKE\b/gi, "ILIKE");
  s = s.replace(/<=>/g, " IS NOT DISTINCT FROM ");
  s = s.replace(/\bAS\s+(UNSIGNED|SIGNED)(\s+INTEGER)?\s*\)/gi, "AS bigint)");
  s = s.replace(/\bAS\s+CHAR(\s*\(\s*\d+\s*\))?\s*\)/gi, "AS text)");
  s = s.replace(/\bAS\s+DATETIME\s*\)/gi, "AS timestamp)");
  s = s.replace(/\bAS\s+DOUBLE\s*\)/gi, "AS double precision)");
  if (/\bGROUP_CONCAT\b/i.test(s)) s = rewriteGroupConcat(s);
  if (/\bJSON_(VALUE|EXTRACT|UNQUOTE)\b/i.test(s)) s = rewriteJson(s);
  if (/\bLIMIT\s+(\?|\d+)\s*,/i.test(s)) throw new Error("MySQL 'LIMIT offset, count' is not supported; use LIMIT … OFFSET …");
  if (/\bSQL_CALC_FOUND_ROWS\b|\bFOUND_ROWS\s*\(/i.test(s)) throw new Error("SQL_CALC_FOUND_ROWS/FOUND_ROWS() is MySQL-only; run a COUNT(*) query");

  // statement shape
  const head = /^\s*\(?\s*(\w+)/.exec(s)?.[1]?.toUpperCase() ?? "";
  const kind: Translated["kind"] =
    head === "SELECT" || head === "WITH" || head === "SHOW" || head === "VALUES" ? "select"
    : head === "INSERT" ? "insert" : head === "UPDATE" ? "update" : head === "DELETE" ? "delete" : "other";
  let ignore = false;
  let table: string | undefined;
  let insertColumns: string[] | undefined;
  let upsertSet: string | undefined;
  if (kind === "insert") {
    s = s.replace(/^\s*INSERT\s+IGNORE\s+/i, () => { ignore = true; return "INSERT "; });
    const im = new RegExp(`^\\s*INSERT\\s+INTO\\s+(?:${IDENT}(\\d+)${IDENT}|"?([\\w]+)"?)(?:\\s+(?:AS\\s+)?\\w+)?\\s*\\(([^)]*)\\)`, "i").exec(s);
    if (im) {
      table = im[1] !== undefined ? idents[Number(im[1])] : im[2];
      insertColumns = im[3].split(",").map((c) => {
        const t = c.trim();
        const idm = new RegExp(`^${IDENT}(\\d+)${IDENT}$`).exec(t);
        return (idm ? idents[Number(idm[1])] : t.replace(/"/g, "")).toLowerCase();
      });
    } else {
      const tm = new RegExp(`^\\s*INSERT\\s+INTO\\s+(?:${IDENT}(\\d+)${IDENT}|"?([\\w]+)"?)`, "i").exec(s);
      if (tm) table = tm[1] !== undefined ? idents[Number(tm[1])] : tm[2];
    }
    const odk = topLevelIndex(s, /\bON\s+DUPLICATE\s+KEY\s+UPDATE\s+/iy);
    if (odk >= 0) {
      upsertSet = s.slice(odk).replace(/^ON\s+DUPLICATE\s+KEY\s+UPDATE\s+/i, "");
      upsertSet = upsertSet.replace(
        new RegExp(`\\bVALUES\\s*\\(\\s*(?:${IDENT}(\\d+)${IDENT}|(\\w+))\\s*\\)`, "gi"),
        (_m, i1: string | undefined, name: string | undefined) => `EXCLUDED."${(i1 !== undefined ? idents[Number(i1)] : name!).toLowerCase()}"`,
      );
      s = s.slice(0, odk);
    }
  }
  const hasReturning = /\bRETURNING\b/i.test(s);

  // 3. placeholders
  const out: unknown[] = [];
  let vi = 0;
  let text = "";
  const addParam = (v: unknown) => { out.push(toParam(v)); return `$${out.length}`; };
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== "?") { text += s[i]; continue; }
    if (vi >= values.length) throw new Error(`SQL has more placeholders than values (${values.length})`);
    let v = values[vi++];
    // A regex bound to REGEXP (now ~*): MySQL/PCRE's \b word boundary is \y in PostgreSQL (\b is backspace there).
    if (typeof v === "string" && /!?~\*\s*$/.test(text)) v = v.replace(/(?<!\\)((?:\\\\)*)\\b/g, "$1\\y");
    if (Array.isArray(v)) {
      if (v.length === 0) { text += "NULL"; continue; }
      text += Array.isArray(v[0])
        ? v.map((row: unknown[]) => `(${row.map(addParam).join(", ")})`).join(", ")
        : v.map(addParam).join(", ");
    } else {
      const ph = addParam(v);
      // untyped parameter in "? IS [NOT] NULL" — give it a type PostgreSQL can resolve
      // and in "? - INTERVAL n UNIT" (MySQL date arithmetic on a date string; PostgreSQL would read it as an interval)
      const rest = s.slice(i + 1);
      text += /^\s+IS\s+(NOT\s+)?NULL\b/i.test(rest) ? `CAST(${ph} AS text)`
        : /^\s*[-+]\s*\(CAST\([^()]* AS numeric\) \* INTERVAL\b/i.test(rest) ? `CAST(${ph} AS timestamp)` : ph;
    }
  }
  if (upsertSet === undefined && vi < values.length) {
    throw new Error(`SQL has fewer placeholders (${vi}) than values (${values.length})`);
  }

  // 4. unmask
  const unmask = (x: string) =>
    x
      .replace(new RegExp(`${LIT}(\\d+)${LIT}`, "g"), (_m, n: string) => `'${literals[Number(n)].replace(/'/g, "''")}'`)
      .replace(new RegExp(`${IDENT}(\\d+)${IDENT}`, "g"), (_m, n: string) => `"${idents[Number(n)].toLowerCase()}"`);
  text = unmask(text);
  if (upsertSet !== undefined) {
    // placeholders inside the SET body continue the numbering
    let body = "";
    for (let i = 0; i < upsertSet.length; i++) {
      if (upsertSet[i] !== "?") { body += upsertSet[i]; continue; }
      if (vi >= values.length) throw new Error("SQL has more placeholders than values");
      body += addParam(values[vi++]);
    }
    if (vi < values.length) throw new Error(`SQL has fewer placeholders (${vi}) than values (${values.length})`);
    upsertSet = unmask(body);
  }
  return {
    text: text.trim().replace(/;\s*$/, ""),
    values: out,
    kind,
    table: table?.toLowerCase(),
    insertColumns,
    ignore,
    upsertSet,
    conflictHint,
    hasReturning,
  };
}

// ---------------------------------------------------------------------------------------------
// Schema knowledge (identity columns, unique keys) for INSERT … RETURNING and upserts
// ---------------------------------------------------------------------------------------------
interface TableInfo { idColumn?: string; uniques: { cols: string[]; primary: boolean }[]; columns: Set<string> }
type SchemaInfo = Map<string, TableInfo>;

async function loadSchema(client: pg.Pool | pg.PoolClient | pg.Client): Promise<SchemaInfo> {
  const info: SchemaInfo = new Map();
  const get = (t: string) => {
    let x = info.get(t);
    if (!x) { x = { uniques: [], columns: new Set() }; info.set(t, x); }
    return x;
  };
  const cols = await client.query<{ t: string; c: string }>(
    `SELECT table_name t, column_name c FROM information_schema.columns WHERE table_schema = current_schema()`,
  );
  for (const r of cols.rows) get(r.t).columns.add(r.c);
  const ids = await client.query<{ t: string; c: string }>(
    `SELECT table_name t, column_name c FROM information_schema.columns
      WHERE table_schema = current_schema() AND (is_identity = 'YES' OR column_default LIKE 'nextval(%')`,
  );
  for (const r of ids.rows) get(r.t).idColumn = r.c;
  const uq = await client.query<{ t: string; cols: string[]; pk: boolean }>(
    `SELECT t.relname t, array_agg(a.attname::text ORDER BY k.ord) cols, i.indisprimary pk
       FROM pg_index i
       JOIN pg_class t ON t.oid = i.indrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(attnum, ord)
       JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
      WHERE n.nspname = current_schema() AND i.indisunique AND i.indpred IS NULL AND i.indexprs IS NULL
      GROUP BY t.relname, i.indexrelid, i.indisprimary`,
  );
  for (const r of uq.rows) get(r.t).uniques.push({ cols: r.cols, primary: r.pk });
  return info;
}

function conflictTarget(tr: Translated, info: TableInfo | undefined): string[] {
  if (tr.conflictHint) return tr.conflictHint;
  if (!info) throw new Error(`ON DUPLICATE KEY UPDATE: unknown table ${tr.table}`);
  const cols = new Set(tr.insertColumns ?? []);
  const candidates = info.uniques.filter((u) => u.cols.every((c) => cols.has(c)));
  if (candidates.length === 1) return candidates[0].cols;
  // Several keys present: MySQL fires on any of them. Prefer a non-primary natural key when the
  // primary key is the identity column (it is then just the copied id).
  const natural = candidates.filter((u) => !u.primary);
  if (natural.length === 1) return natural[0].cols;
  throw new Error(
    `ON DUPLICATE KEY UPDATE on ${tr.table}: ${candidates.length ? "several" : "no"} unique keys match the inserted columns ` +
      `(${candidates.map((c) => c.cols.join("+")).join(" | ") || "none"}); add a /*conflict: col1, col2*/ hint`,
  );
}

/**
 * In MySQL's ON DUPLICATE KEY UPDATE a bare column on the right of `=` means the existing row's value; in
 * PostgreSQL's DO UPDATE SET it is ambiguous (target row vs EXCLUDED). Qualify bare references to the table's
 * columns on the right-hand sides with the table name. Assignment targets, `x.col`, function names, type names
 * after AS and string literals are left alone.
 */
export function qualifyUpsertSet(set: string, table: string, columns: Set<string>): string {
  let out = "";
  let depth = 0;
  let rhs = false;
  let prevWord = "";
  for (let i = 0; i < set.length; ) {
    const ch = set[i];
    if (ch === "'") {
      let j = i + 1;
      for (; j < set.length; j++) {
        if (set[j] === "'" && set[j + 1] === "'") j++;
        else if (set[j] === "'") break;
      }
      out += set.slice(i, j + 1);
      i = j + 1;
      prevWord = "";
      continue;
    }
    const m = /^(?:"([^"]+)"|([A-Za-z_]\w*))/.exec(set.slice(i));
    if (m && !(i > 0 && /[\w$]/.test(set[i - 1]))) {
      const name = (m[1] ?? m[2]).toLowerCase();
      const before = out.trimEnd();
      const after = set.slice(i + m[0].length).trimStart();
      const bare =
        rhs && columns.has(name) && !before.endsWith(".") && !/^[.('"]/.test(after) &&
        !["AS", "TIME", "INTERVAL"].includes(prevWord);
      out += bare ? `"${table}"."${name}"` : m[0];
      prevWord = m[2] ? m[2].toUpperCase() : "";
      i += m[0].length;
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (depth === 0 && ch === ",") rhs = false;
    else if (depth === 0 && ch === "=" && !rhs) rhs = true;
    if (!/\s/.test(ch)) prevWord = "";
    out += ch;
    i++;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Executor
// ---------------------------------------------------------------------------------------------
const NO_FIELDS: FieldPacket[] = [];

function header(affectedRows: number, insertId = 0): ResultSetHeader {
  return { insertId, affectedRows, changedRows: affectedRows, fieldCount: 0, info: "", serverStatus: 0, warningStatus: 0 };
}

export interface ExecOptions {
  /** Called with every failed statement (dev diagnostics). */
  onError?: (err: SqlError, translatedSql: string, originalSql: string) => void;
}

async function run(
  client: pg.Pool | pg.PoolClient,
  schema: () => Promise<SchemaInfo>,
  sqlOrOpts: string | QueryOptions,
  values: unknown,
  opts: ExecOptions,
): Promise<[QueryResultType, FieldPacket[]]> {
  const sql = typeof sqlOrOpts === "string" ? sqlOrOpts : sqlOrOpts.sql;
  const vals = typeof sqlOrOpts === "string" ? values : (sqlOrOpts.values ?? values);
  const tr = translate(sql, vals);
  let text = tr.text;
  let wantsId = false;
  let isUpsert = false;
  if (tr.kind === "insert") {
    const info = tr.table ? (await schema()).get(tr.table) : undefined;
    if (tr.upsertSet !== undefined) {
      const target = conflictTarget(tr, info);
      text += ` ON CONFLICT (${target.map((c) => `"${c}"`).join(", ")}) DO UPDATE SET ${info ? qualifyUpsertSet(tr.upsertSet, tr.table!, info.columns) : tr.upsertSet}`;
      isUpsert = true;
    } else if (tr.ignore) {
      text += " ON CONFLICT DO NOTHING";
    }
    if (!tr.hasReturning) {
      const ret: string[] = [];
      if (info?.idColumn) { ret.push(`"${info.idColumn}" AS "__vp_id"`); wantsId = true; }
      if (isUpsert) ret.push(`(xmax = 0) AS "__vp_inserted"`);
      if (ret.length) text += ` RETURNING ${ret.join(", ")}`;
    }
  }
  let res: pg.QueryResult;
  try {
    res = await client.query({ text, values: tr.values as unknown[] });
  } catch (e) {
    const err = new SqlError(e as Error, text);
    opts.onError?.(err, text, sql);
    throw err;
  }
  const fields = res.fields?.map((f) => ({ name: f.name })) ?? NO_FIELDS;
  if (tr.kind === "insert" && !tr.hasReturning) {
    const rows = res.rows as RowDataPacket[];
    const insertId = wantsId && rows.length ? Number(rows[0].__vp_id) : 0;
    // MySQL counts an upsert that updated as 2 affected rows
    const affected = isUpsert ? rows.reduce((n, r) => n + (r.__vp_inserted ? 1 : 2), 0) : (res.rowCount ?? 0);
    return [header(affected, insertId), NO_FIELDS];
  }
  if (tr.kind === "select" || tr.hasReturning) return [res.rows as RowDataPacket[], fields];
  return [header(res.rowCount ?? 0), NO_FIELDS];
}

export interface CreatePoolOptions extends ExecOptions {
  connectionLimit?: number;
  /** pg ssl option; default: sslFromEnv() (DATABASE_SSL), else whatever the URL says (?sslmode=). */
  ssl?: pg.PoolConfig["ssl"];
  /** Statement timeout in ms (default 30000). */
  statementTimeoutMs?: number;
}

/**
 * pg ssl option from DATABASE_SSL: "require" = encrypted, certificate not verified (self-signed servers);
 * "verify" = encrypted and verified; unset = undefined (no SSL unless the URL asks for it).
 * Keep sslmode out of DATABASE_URL when using this: pg lets the URL's sslmode override the ssl option.
 */
export function sslFromEnv(value = process.env.DATABASE_SSL): pg.PoolConfig["ssl"] {
  if (value === "require") return { rejectUnauthorized: false };
  if (value === "verify") return true;
  return undefined;
}

/** Create a mysql2-compatible pool on PostgreSQL. */
export function createPool(url: string, options: CreatePoolOptions = {}): Pool {
  if (!/^postgres(ql)?:\/\//.test(url)) throw new Error("DATABASE_URL must start with postgres://");
  const pool = new pg.Pool({
    connectionString: url,
    max: options.connectionLimit ?? 10,
    ssl: options.ssl ?? sslFromEnv(),
    statement_timeout: options.statementTimeoutMs ?? 30000,
    // Request timeouts (2026-12-27): a dead or unreachable database fails fast instead of hanging the request.
    // query_timeout is the client-side backstop for a statement whose server-side timeout never arrives (network).
    connectionTimeoutMillis: 10000,
    ...(options.statementTimeoutMs === 0 ? {} : { query_timeout: (options.statementTimeoutMs ?? 30000) + 5000 }),
    idleTimeoutMillis: 30000,
    application_name: "vpapp",
    // UTC for every session, set at connection start (no extra query racing the first statement).
    options: "-c TimeZone=UTC",
  });
  // A dropped idle connection must not crash the process.
  pool.on("error", (e) => console.error("[db] idle client error:", e.message));

  let schemaPromise: Promise<SchemaInfo> | null = null;
  const schema = () => {
    if (!schemaPromise) schemaPromise = loadSchema(pool).catch((e) => { schemaPromise = null; throw e; });
    return schemaPromise;
  };
  const q = <T extends QueryResultType>(c: pg.Pool | pg.PoolClient) =>
    (sql: string | QueryOptions, values?: unknown) =>
      run(c, schema, sql, values, options) as unknown as Promise<[T, FieldPacket[]]>;

  return {
    pg: pool,
    query: <T extends QueryResultType>(sql: string | QueryOptions, values?: unknown) => q<T>(pool)(sql, values),
    execute: <T extends QueryResultType>(sql: string | QueryOptions, values?: unknown) => q<T>(pool)(sql, values),
    async getConnection() {
      const client = await pool.connect();
      let released = false;
      const conn: PoolConnection = {
        query: <T extends QueryResultType>(sql: string | QueryOptions, values?: unknown) => q<T>(client)(sql, values),
        execute: <T extends QueryResultType>(sql: string | QueryOptions, values?: unknown) => q<T>(client)(sql, values),
        beginTransaction: async () => { await client.query("BEGIN"); },
        commit: async () => { await client.query("COMMIT"); },
        rollback: async () => { await client.query("ROLLBACK"); },
        release: () => { if (!released) { released = true; client.release(); } },
        end: async () => { conn.release(); },
      };
      return conn;
    },
    end: () => pool.end(),
  };
}

/**
 * A single connection (mysql2 createConnection). Same API as a pool connection.
 * The pool allows a second client only for the one-time schema lookup (INSERTs need it for insertId / upserts);
 * with a limit of 1 that lookup would wait forever for the checked-out connection.
 */
export async function createConnection(url: string, options: CreatePoolOptions = {}): Promise<PoolConnection & { pool: Pool }> {
  const p = createPool(url, { ...options, connectionLimit: 2 });
  const c = await p.getConnection();
  return { ...c, pool: p, end: async () => { c.release(); await p.end(); } };
}
