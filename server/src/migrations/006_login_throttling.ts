export const loginThrottlingMigration = `
CREATE TABLE login_attempts (
  id TEXT PRIMARY KEY,
  principal_hash TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  attempted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_login_attempts_principal_time ON login_attempts(principal_hash,attempted_at);
CREATE INDEX idx_login_attempts_source_time ON login_attempts(source_hash,attempted_at);
`;
