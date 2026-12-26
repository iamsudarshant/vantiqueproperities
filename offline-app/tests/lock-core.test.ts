// Run with `npm test` (Node 22+ built-in test runner; strips TypeScript types, no extra packages).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BASE_LOCKOUT_MS, MAX_LOCKOUT_MS, checkNewPin, daysLeft, effectiveNow, formatWait, hashPin, isExpired, isPinRecord,
  lockoutMs, needsRelock, remainingLockMs, verifyPin,
} from "../src/lock-core.ts";

const DAY = 86_400_000;

test("weak PINs are rejected", () => {
  for (const pin of ["", "12345", "1234567", "12a456", "000000", "999999", "123456", "012345", "456789", "987654", "543210", "121212", "123123", "907907"]) {
    assert.equal(checkNewPin(pin).ok, false, pin);
  }
});

test("reasonable PINs are accepted", () => {
  for (const pin of ["284716", "135790", "112358", "901234", "246810", "100200"]) assert.equal(checkNewPin(pin).ok, true, pin);
});

test("lockout: free attempts, then 30 s doubling, capped", () => {
  for (let n = 0; n < 5; n++) assert.equal(lockoutMs(n), 0);
  assert.equal(lockoutMs(5), BASE_LOCKOUT_MS);
  assert.equal(lockoutMs(6), 60_000);
  assert.equal(lockoutMs(7), 120_000);
  assert.equal(lockoutMs(10), 30_000 * 32);
  assert.equal(lockoutMs(40), MAX_LOCKOUT_MS);
  assert.equal(lockoutMs(10_000), MAX_LOCKOUT_MS);
  assert.equal(remainingLockMs(1000, 400), 600);
  assert.equal(remainingLockMs(1000, 4000), 0);
});

test("formatWait", () => {
  assert.equal(formatWait(28_000), "0:28");
  assert.equal(formatWait(27_001), "0:28");
  assert.equal(formatWait(240_000), "4:00");
  assert.equal(formatWait(3_720_000), "1:02:00");
});

test("relock only after more than 2 minutes in the background", () => {
  assert.equal(needsRelock(null, 10), false);
  assert.equal(needsRelock(0, 120_000), false);
  assert.equal(needsRelock(0, 120_001), true);
});

test("build expiry", () => {
  const built = Date.UTC(2026, 0, 1);
  assert.equal(isExpired(built, 120, built + 119 * DAY), false);
  assert.equal(isExpired(built, 120, built + 120 * DAY), true);
  assert.equal(isExpired(built, 0, built + 9999 * DAY), false);
  assert.equal(daysLeft(built, 120, built + 100 * DAY), 20);
  // Winding the clock back doesn't help once a later time has been seen.
  assert.equal(effectiveNow(built, built + 200 * DAY), built + 200 * DAY);
  assert.equal(effectiveNow(built + 5, null), built + 5);
});

test("PBKDF2 hash verifies only the right PIN and never stores it", async () => {
  const rec = await hashPin("284716");
  assert.ok(isPinRecord(rec));
  assert.ok(rec.iter >= 150_000);
  assert.ok(!JSON.stringify(rec).includes("284716"));
  assert.equal(await verifyPin("284716", rec), true);
  assert.equal(await verifyPin("284717", rec), false);
  const again = await hashPin("284716");
  assert.notEqual(again.salt, rec.salt);
  assert.notEqual(again.hash, rec.hash);
  assert.equal(isPinRecord({ v: 1, iter: 1000, salt: "a", hash: "b" }), false);
});
