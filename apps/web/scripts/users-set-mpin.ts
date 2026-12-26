/**
 * Creates or updates a user and sets their MPIN (CLI, for bootstrapping admins).
 *
 *   MPIN_VALUE=<6 digits> npx tsx --conditions=react-server --env-file=.env.local scripts/users-set-mpin.ts --email someone@example.com --role admin
 *   MPIN_VALUE=<6 digits> npx tsx --conditions=react-server --env-file=.env.local scripts/users-set-mpin.ts --phone 98xxxxxxxx --role admin
 *
 * The PIN is read ONLY from the MPIN_VALUE environment variable (set it for this one command; never put it in a file,
 * argv or shell history you keep). It is never printed. Options:
 *   --role user|agent|editor|admin   (default admin)
 *   --must-change                    force the user to choose a new MPIN at next sign-in (default: not forced)
 *
 * Upserts by identifier: an existing account is re-activated, given the role and the new MPIN, and its lock cleared.
 * Phone numbers are normalised to E.164 (10-digit Indian numbers get +91). Audit-logged as user.mpin_set_cli.
 */
import { createConnection, type ResultSetHeader, type RowDataPacket } from "../src/lib/pg-compat";
import { hashMpin, isMpinFormat, maskPhone, normalizePhone, weakMpinReason } from "../src/lib/mpin";

const ROLES = ["user", "agent", "editor", "admin"] as const;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const pin = process.env.MPIN_VALUE ?? "";
  delete process.env.MPIN_VALUE;
  if (!isMpinFormat(pin)) throw new Error("Set MPIN_VALUE to exactly 6 digits for this command.");
  const weak = weakMpinReason(pin);
  if (weak) throw new Error(`MPIN_VALUE rejected: ${weak}`);

  const emailArg = arg("email")?.trim().toLowerCase();
  const phoneArg = arg("phone");
  if (!!emailArg === !!phoneArg) throw new Error("Give exactly one of --email or --phone.");
  const role = (arg("role") ?? "admin") as (typeof ROLES)[number];
  if (!ROLES.includes(role)) throw new Error(`--role must be one of ${ROLES.join(", ")}`);
  const mustChange = process.argv.includes("--must-change") ? 1 : 0;

  let col: "email" | "phone";
  let value: string;
  if (emailArg) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailArg)) throw new Error("Invalid --email.");
    col = "email";
    value = emailArg;
  } else {
    const p = normalizePhone(phoneArg!);
    if (!p) throw new Error("Invalid --phone (10-digit Indian mobile, or +country code and number).");
    col = "phone";
    value = p;
  }
  const shown = col === "phone" ? maskPhone(value) : value;

  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const conn = await createConnection(url);
  try {
    const hash = await hashMpin(pin);
    const [rows] = await conn.query<RowDataPacket[]>(`SELECT id FROM users WHERE ${col} = ? LIMIT 1`, [value]);
    let id: number;
    let created = false;
    if (rows[0]) {
      id = Number(rows[0].id);
      await conn.query(
        `UPDATE users SET role = ?, is_active = 1, mpin_hash = ?, mpin_set_at = UTC_TIMESTAMP(), must_change_mpin = ?,
                mpin_failed_count = 0, mpin_lockouts = 0, mpin_locked_until = NULL WHERE id = ?`,
        [role, hash, mustChange, id],
      );
    } else {
      const [res] = await conn.query<ResultSetHeader>(
        `INSERT INTO users (${col}, role, is_active, mpin_hash, mpin_set_at, must_change_mpin) VALUES (?, ?, 1, ?, UTC_TIMESTAMP(), ?)`,
        [value, role, hash, mustChange],
      );
      id = res.insertId;
      created = true;
    }
    await conn.query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (NULL, 'user.mpin_set_cli', 'user', ?, ?)", [
      String(id), JSON.stringify({ created, role, must_change_mpin: mustChange }),
    ]);
    console.log(`${created ? "Created" : "Updated"} user #${id} (${shown}) as active ${role}; MPIN set${mustChange ? " (must change at next sign-in)" : ""}.`);
  } finally {
    await conn.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
