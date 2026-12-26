-- 041: owner requests 2026-12-16 (second batch). Additive and re-runnable; deletes nothing.
--  * Prices per configuration: one builder ASKING price (public) and an optional SELLABLE price (staff only), whole
--    rupees. The old min–max range becomes the asking price (asking = lowest); price_min_inr / price_max_inr stay and
--    are kept equal to the asking price by the app, so lists, filters and compare keep working.
--  * Possession and soft-possession dates per project (staff only).
--  * Offline app: device tokens, an idempotency log for synced operations, and a change feed of projects
--    (project_changes, filled by triggers so every writer — web, offline sync, imports — is covered).

SET NAMES utf8mb4;

ALTER TABLE project_configurations
  ADD COLUMN IF NOT EXISTS asking_price_inr BIGINT NULL AFTER price_max_inr,
  ADD COLUMN IF NOT EXISTS sellable_price_inr BIGINT NULL AFTER asking_price_inr;

UPDATE project_configurations SET asking_price_inr = COALESCE(price_min_inr, price_max_inr)
 WHERE asking_price_inr IS NULL AND COALESCE(price_min_inr, price_max_inr) IS NOT NULL;

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS possession_date DATE NULL,
  ADD COLUMN IF NOT EXISTS soft_possession_date DATE NULL,
  ADD COLUMN IF NOT EXISTS possession_updated_by BIGINT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS possession_updated_at DATETIME NULL;

CREATE TABLE IF NOT EXISTS offline_devices (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id       BIGINT UNSIGNED NOT NULL,
  token_hash    CHAR(64) NOT NULL,
  device_name   VARCHAR(120) NULL,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_used_at  DATETIME NULL,
  expires_at    DATETIME NOT NULL,
  revoked_at    DATETIME NULL,
  UNIQUE KEY uq_offline_token (token_hash),
  KEY ix_offline_user (user_id),
  CONSTRAINT fk_offline_devices_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS offline_ops (
  op_id       VARCHAR(64) NOT NULL PRIMARY KEY,
  user_id     BIGINT UNSIGNED NOT NULL,
  device_id   BIGINT UNSIGNED NULL,
  op_type     VARCHAR(40) NOT NULL,
  ok          TINYINT(1) NOT NULL,
  result_id   BIGINT NULL,
  error       VARCHAR(500) NULL,
  client_at   DATETIME NULL,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_offline_ops_user (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS project_changes (
  seq         BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  project_id  BIGINT UNSIGNED NOT NULL,
  changed_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_project_changes_project (project_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TRIGGER IF EXISTS trg_pc_projects_ins;
DROP TRIGGER IF EXISTS trg_pc_projects_upd;
DROP TRIGGER IF EXISTS trg_pc_configs_ins;
DROP TRIGGER IF EXISTS trg_pc_configs_upd;
DROP TRIGGER IF EXISTS trg_pc_configs_del;
DROP TRIGGER IF EXISTS trg_pc_contacts_ins;
DROP TRIGGER IF EXISTS trg_pc_contacts_upd;
DROP TRIGGER IF EXISTS trg_pc_contacts_del;
DROP TRIGGER IF EXISTS trg_pc_media_ins;
DROP TRIGGER IF EXISTS trg_pc_media_upd;
DROP TRIGGER IF EXISTS trg_pc_media_del;
DROP TRIGGER IF EXISTS trg_pc_assets_upd;
DROP TRIGGER IF EXISTS trg_pc_rera_ins;
DROP TRIGGER IF EXISTS trg_pc_rera_upd;

CREATE TRIGGER trg_pc_projects_ins AFTER INSERT ON projects FOR EACH ROW INSERT INTO project_changes (project_id) VALUES (NEW.id);
CREATE TRIGGER trg_pc_projects_upd AFTER UPDATE ON projects FOR EACH ROW INSERT INTO project_changes (project_id) VALUES (NEW.id);
CREATE TRIGGER trg_pc_configs_ins AFTER INSERT ON project_configurations FOR EACH ROW INSERT INTO project_changes (project_id) VALUES (NEW.project_id);
CREATE TRIGGER trg_pc_configs_upd AFTER UPDATE ON project_configurations FOR EACH ROW INSERT INTO project_changes (project_id) VALUES (NEW.project_id);
CREATE TRIGGER trg_pc_configs_del AFTER DELETE ON project_configurations FOR EACH ROW INSERT INTO project_changes (project_id) VALUES (OLD.project_id);
CREATE TRIGGER trg_pc_contacts_ins AFTER INSERT ON project_contacts FOR EACH ROW INSERT INTO project_changes (project_id) VALUES (NEW.project_id);
CREATE TRIGGER trg_pc_contacts_upd AFTER UPDATE ON project_contacts FOR EACH ROW INSERT INTO project_changes (project_id) VALUES (NEW.project_id);
CREATE TRIGGER trg_pc_contacts_del AFTER DELETE ON project_contacts FOR EACH ROW INSERT INTO project_changes (project_id) VALUES (OLD.project_id);
CREATE TRIGGER trg_pc_media_ins AFTER INSERT ON project_media FOR EACH ROW INSERT INTO project_changes (project_id) VALUES (NEW.project_id);
CREATE TRIGGER trg_pc_media_upd AFTER UPDATE ON project_media FOR EACH ROW INSERT INTO project_changes (project_id) VALUES (NEW.project_id);
CREATE TRIGGER trg_pc_media_del AFTER DELETE ON project_media FOR EACH ROW INSERT INTO project_changes (project_id) VALUES (OLD.project_id);
CREATE TRIGGER trg_pc_assets_upd AFTER UPDATE ON media_assets FOR EACH ROW INSERT INTO project_changes (project_id) SELECT pm.project_id FROM project_media pm WHERE pm.media_id = NEW.id;
CREATE TRIGGER trg_pc_rera_ins AFTER INSERT ON rera_registrations FOR EACH ROW INSERT INTO project_changes (project_id) SELECT NEW.project_id FROM DUAL WHERE NEW.project_id IS NOT NULL;
CREATE TRIGGER trg_pc_rera_upd AFTER UPDATE ON rera_registrations FOR EACH ROW INSERT INTO project_changes (project_id) SELECT NEW.project_id FROM DUAL WHERE NEW.project_id IS NOT NULL;
