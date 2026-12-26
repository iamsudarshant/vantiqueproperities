import { createConnection } from "../src/lib/pg-compat";
import { hashMpin } from "../src/lib/mpin";
import { E2E_ADMIN_EMAIL, E2E_DATABASE_URL, E2E_TEST_MPIN } from "../playwright.config";

/** Seeds the E2E admin with the made-up test MPIN so specs sign in without spending email codes. */
export default async function globalSetup() {
  const conn = await createConnection(E2E_DATABASE_URL);
  try {
    await conn.query(
      `INSERT INTO users (email, role, mpin_hash, mpin_set_at) VALUES (?, 'admin', ?, UTC_TIMESTAMP())
       ON DUPLICATE KEY UPDATE role = 'admin', is_active = 1, mpin_hash = VALUES(mpin_hash), mpin_set_at = VALUES(mpin_set_at),
         mpin_failed_count = 0, mpin_locked_until = NULL, must_change_mpin = 0`,
      [E2E_ADMIN_EMAIL, await hashMpin(E2E_TEST_MPIN)],
    );
  } finally {
    await conn.end();
  }
}
