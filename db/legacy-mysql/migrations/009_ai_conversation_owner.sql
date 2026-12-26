-- 009_ai_conversation_owner.sql
-- Anonymous assistant conversations were identified only by their sequential id, so anyone could continue
-- (and have the model repeat) another visitor's conversation. Anonymous conversations are now bound to a
-- keyed hash of the client IP (same keyed SHA-256 as auth_otps.ip_hash); signed-in ones to user_id.
ALTER TABLE ai_conversations ADD COLUMN client_hash CHAR(64) NULL AFTER user_id;
