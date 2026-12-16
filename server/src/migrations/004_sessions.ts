export const sessionsMigration = `
CREATE TABLE refresh_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  replaced_by TEXT REFERENCES refresh_sessions(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);
CREATE INDEX idx_refresh_sessions_user ON refresh_sessions(user_id,expires_at);
CREATE INDEX idx_refresh_sessions_expiry ON refresh_sessions(expires_at);
`;
