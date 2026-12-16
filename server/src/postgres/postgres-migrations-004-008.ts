export const postgresSessionsMigration = `
CREATE TABLE refresh_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  replaced_by TEXT REFERENCES refresh_sessions(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);
CREATE INDEX idx_refresh_sessions_user ON refresh_sessions(user_id,expires_at);
CREATE INDEX idx_refresh_sessions_expiry ON refresh_sessions(expires_at);
`;

export const postgresOrderReadPermissionMigration = `
INSERT INTO permissions(id,code,description)
VALUES('perm-orders-read-any','orders:read:any','قراءة طلبات جميع العملاء');
INSERT INTO role_permissions(role_id,permission_id) VALUES
 ('role-order-manager','perm-orders-read-any'),
 ('role-admin','perm-orders-read-any');
`;

export const postgresLoginThrottlingMigration = `
CREATE TABLE login_attempts (
  id TEXT PRIMARY KEY,
  principal_hash TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_login_attempts_principal_time ON login_attempts(principal_hash,attempted_at);
CREATE INDEX idx_login_attempts_source_time ON login_attempts(source_hash,attempted_at);
`;

export const postgresRefreshFamiliesMigration = `
ALTER TABLE refresh_sessions ADD COLUMN family_id TEXT;
UPDATE refresh_sessions SET family_id=id WHERE family_id IS NULL;
CREATE INDEX idx_refresh_sessions_family ON refresh_sessions(family_id,revoked_at);
`;

export const postgresSingleDefaultPriceListMigration = `
CREATE UNIQUE INDEX idx_single_default_price_list
ON price_lists(is_default) WHERE is_default=1;
`;
