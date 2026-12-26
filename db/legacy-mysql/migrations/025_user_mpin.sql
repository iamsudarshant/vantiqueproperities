-- 025: MPIN sign-in (identifier + 6-digit PIN) for staff accounts.
--  * users.email becomes nullable so phone-only accounts can exist; at least one identifier is required.
--  * users.phone (already present, unused so far) holds E.164 numbers (e.g. +9198xxxxxxxx) and becomes unique.
--  * mpin_hash: "scrypt$N$r$p$salt$hash" (Node crypto.scrypt, random 16-byte salt). The PIN itself is never stored.
--  * mpin_failed_count / mpin_locked_until / mpin_lockouts: per-account brute-force lock (5 failures -> 15 min,
--    doubling on repeated lockouts, capped at 24 h; reset on a successful sign-in).
--  * must_change_mpin: set when an admin resets someone's MPIN; the user must choose a new one before using /admin.

UPDATE users SET phone = NULL WHERE phone IS NOT NULL AND TRIM(phone) = '';

ALTER TABLE users
  MODIFY email VARCHAR(254) NULL,
  ADD COLUMN mpin_hash          VARCHAR(255) NULL AFTER phone,
  ADD COLUMN mpin_set_at        DATETIME NULL AFTER mpin_hash,
  ADD COLUMN mpin_failed_count  SMALLINT UNSIGNED NOT NULL DEFAULT 0 AFTER mpin_set_at,
  ADD COLUMN mpin_locked_until  DATETIME NULL AFTER mpin_failed_count,
  ADD COLUMN mpin_lockouts      SMALLINT UNSIGNED NOT NULL DEFAULT 0 AFTER mpin_locked_until,
  ADD COLUMN must_change_mpin   TINYINT(1) NOT NULL DEFAULT 0 AFTER mpin_lockouts,
  ADD UNIQUE KEY uq_users_phone (phone),
  ADD CONSTRAINT chk_users_identifier CHECK (email IS NOT NULL OR phone IS NOT NULL);
