export const notificationsMigration = `
CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  recipient_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  type TEXT NOT NULL CHECK(length(trim(type)) BETWEEN 2 AND 80),
  entity_type TEXT NOT NULL CHECK(length(trim(entity_type)) BETWEEN 2 AND 80),
  entity_id TEXT NOT NULL CHECK(length(trim(entity_id)) BETWEEN 1 AND 160),
  title_ar TEXT NOT NULL CHECK(length(trim(title_ar)) BETWEEN 1 AND 240),
  title_en TEXT NOT NULL CHECK(length(trim(title_en)) BETWEEN 1 AND 240),
  body_ar TEXT NOT NULL CHECK(length(trim(body_ar)) BETWEEN 1 AND 1000),
  body_en TEXT NOT NULL CHECK(length(trim(body_en)) BETWEEN 1 AND 1000),
  action_path TEXT,
  status TEXT NOT NULL DEFAULT 'unread' CHECK(status IN ('unread','read','resolved','expired')),
  dedupe_key TEXT NOT NULL CHECK(length(trim(dedupe_key)) BETWEEN 1 AND 240),
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  read_at TEXT,
  resolved_at TEXT,
  UNIQUE(company_id,id),
  UNIQUE(recipient_user_id,company_id,dedupe_key),
  FOREIGN KEY(company_id,recipient_user_id) REFERENCES user_company_access(company_id,user_id) ON DELETE RESTRICT
);
CREATE INDEX idx_notifications_inbox ON notifications(recipient_user_id,company_id,status,created_at,id);
CREATE INDEX idx_notifications_company_entity ON notifications(company_id,entity_type,entity_id,created_at);
CREATE TRIGGER notification_expiry_validate BEFORE INSERT ON notifications
WHEN NEW.expires_at IS NOT NULL AND NEW.expires_at<=NEW.created_at
BEGIN SELECT RAISE(ABORT,'notification expiry must be after creation'); END;
CREATE TRIGGER notification_state_validate BEFORE UPDATE OF status ON notifications
WHEN (NEW.status='read' AND NEW.read_at IS NULL)
  OR (NEW.status='resolved' AND (NEW.read_at IS NULL OR NEW.resolved_at IS NULL))
  OR (NEW.status='unread' AND (NEW.read_at IS NOT NULL OR NEW.resolved_at IS NOT NULL))
BEGIN SELECT RAISE(ABORT,'notification state timestamps do not match status'); END;
`;
