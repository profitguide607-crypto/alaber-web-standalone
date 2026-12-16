export const syncEntityLocksMigration = `
CREATE TABLE sync_entity_locks (
  scope_key TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  owner_token TEXT NOT NULL,
  lease_until INTEGER NOT NULL,
  acquired_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(scope_key,entity_type,entity_id)
);
CREATE INDEX idx_sync_entity_locks_lease ON sync_entity_locks(lease_until);
`;
