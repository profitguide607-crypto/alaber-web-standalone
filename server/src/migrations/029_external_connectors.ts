export const externalConnectorsMigration = `
CREATE TABLE connector_sync_runs (
  id TEXT PRIMARY KEY,
  connector_type TEXT NOT NULL,
  operation TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('planned','running','succeeded','failed','retryable')),
  idempotency_key TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  response_code INTEGER,
  error_code TEXT,
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  finished_at TEXT,
  UNIQUE(connector_type,idempotency_key)
);
CREATE INDEX idx_connector_sync_runs_status ON connector_sync_runs(connector_type,status,started_at);
`;
