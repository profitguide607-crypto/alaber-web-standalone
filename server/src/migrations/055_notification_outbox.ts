export const notificationOutboxMigration = `
CREATE TABLE notification_outbox (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  event_key TEXT NOT NULL,
  recipient_user_id TEXT REFERENCES users(id) ON DELETE RESTRICT,
  permission TEXT,
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','processed','failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts>=0),
  available_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  processed_at TEXT,
  UNIQUE(company_id,event_key)
);
CREATE INDEX idx_notification_outbox_ready ON notification_outbox(status,available_at,created_at,id);
`;
