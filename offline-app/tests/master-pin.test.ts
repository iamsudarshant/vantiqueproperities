import { test } from "node:test";
import assert from "node:assert/strict";
import { isPinRecord } from "../src/lock-core.ts";
import { MASTER_PIN_RECORD, verifyMasterPin } from "../src/master-pin.ts";

// Test-only record for a different PIN (482915), made with scripts/master-pin-hash.mjs. Not the real master PIN.
const TEST_RECORD = { v: 1 as const, iter: 210000, salt: "BZN3Wi6otwI90lpsvH245Q==", hash: "3VKx0i6ZC5Zl/j6LAFGR9zji1BXuDJe5XP1dcpxlaE8=" };

test("master PIN verification uses a salted PBKDF2 record", async () => {
  assert.equal(await verifyMasterPin("482915", TEST_RECORD), true);
  assert.equal(await verifyMasterPin("482916", TEST_RECORD), false);
  assert.equal(await verifyMasterPin("48291", TEST_RECORD), false);
  assert.equal(await verifyMasterPin("abcdef", TEST_RECORD), false);
});

test("the shipped master PIN record is a hash, not a PIN", async () => {
  assert.ok(isPinRecord(MASTER_PIN_RECORD));
  assert.ok(MASTER_PIN_RECORD.iter >= 210_000);
  assert.ok(!/\d{6}/.test(MASTER_PIN_RECORD.salt + MASTER_PIN_RECORD.hash), "no 6-digit number in salt or hash");
  assert.equal(await verifyMasterPin("482915"), false);
});
