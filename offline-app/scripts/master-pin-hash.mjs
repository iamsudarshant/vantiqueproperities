#!/usr/bin/env node
/**
 * Generates the salted PBKDF2-SHA-256 record for the admin's MASTER PIN (used by "Forgot PIN?").
 * Paste the printed object into src/master-pin.ts (MASTER_PIN_RECORD), then rebuild and redistribute the app.
 *
 * The PIN is read from the MASTER_PIN environment variable or, when that is unset, typed at a hidden prompt.
 * It is never taken from the command line arguments (they end up in shell history).
 *
 *   node scripts/master-pin-hash.mjs                       (asks for the PIN)
 *   PowerShell: $env:MASTER_PIN = Read-Host -MaskInput; node scripts/master-pin-hash.mjs; Remove-Item Env:MASTER_PIN
 */
import { pbkdf2Sync, randomBytes } from "node:crypto";

const ITERATIONS = 210_000; // same as the app PIN (src/lock-core.ts PBKDF2_ITERATIONS)

function prompt(question) {
  return new Promise((resolve, reject) => {
    const { stdin, stdout } = process;
    if (!stdin.isTTY) return reject(new Error("No terminal: set MASTER_PIN in the environment instead."));
    stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let pin = "";
    const onData = (ch) => {
      if (ch === "\u0003") { stdout.write("\n"); process.exit(130); }
      if (ch === "\r" || ch === "\n") {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.off("data", onData);
        stdout.write("\n");
        resolve(pin);
        return;
      }
      if (ch === "\u0008" || ch === "\u007f") { pin = pin.slice(0, -1); return; }
      pin += ch;
    };
    stdin.on("data", onData);
  });
}

const pin = process.env.MASTER_PIN ?? (await prompt("Master PIN (6 digits, hidden): "));
if (!/^\d{6}$/.test(pin)) {
  console.error("The master PIN must be exactly 6 digits.");
  process.exit(1);
}
if (process.env.MASTER_PIN == null) {
  const again = await prompt("Type it again: ");
  if (again !== pin) {
    console.error("The two entries differ.");
    process.exit(1);
  }
}
const salt = randomBytes(16);
const hash = pbkdf2Sync(pin, salt, ITERATIONS, 32, "sha256");
const record = { v: 1, iter: ITERATIONS, salt: salt.toString("base64"), hash: hash.toString("base64") };
console.log("Paste into src/master-pin.ts:\n");
console.log(`export const MASTER_PIN_RECORD: PinRecord = ${JSON.stringify(record)};`);
