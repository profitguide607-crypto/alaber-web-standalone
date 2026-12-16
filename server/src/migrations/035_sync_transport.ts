export const syncTransportMigration = `
CREATE TABLE sync_events (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  actor_user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_sync_events_sequence ON sync_events(sequence);
CREATE INDEX idx_sync_events_entity ON sync_events(entity_type, entity_id, version);
CREATE TABLE sync_push_idempotency (
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(user_id, device_id, operation_id)
);
CREATE TABLE sync_conflict_resolutions (
  conflict_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  resolution TEXT NOT NULL CHECK (resolution IN ('local','remote')),
  resolved_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
`;
