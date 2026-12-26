/**
 * The admin's MASTER PIN for "Forgot PIN?" (owner decision 2026-12-16). It is the same on every copy of the app and
 * known only to the admin. Only a salted PBKDF2-SHA-256 hash is stored here, never the PIN.
 * To change it: run `node scripts/master-pin-hash.mjs`, paste the printed record below, then rebuild and redistribute.
 */
import { verifyPin, type PinRecord } from "./lock-core.ts";

export const MASTER_PIN_RECORD: PinRecord = {"v":1,"iter":210000,"salt":"pk2RfaCWyItM0txX/wBL+g==","hash":"OXNyXOE9ESIUvOkCnL9kIk1l8MiGQ1rHgfKP2svhqVQ="};

/** True only for the admin's master PIN. `record` is injectable for tests. */
export function verifyMasterPin(pin: string, record: PinRecord = MASTER_PIN_RECORD): Promise<boolean> {
  if (!/^\d{6}$/.test(pin)) return Promise.resolve(false);
  return verifyPin(pin, record);
}
