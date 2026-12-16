export const nativeDefinitionReconciliationMigration = `
CREATE TABLE native_definition_reconcile_chunks (
 workspace_id TEXT NOT NULL REFERENCES native_identity_imports(workspace_id) ON DELETE RESTRICT,
 transfer_id TEXT NOT NULL,
 owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 identity_request_hash TEXT NOT NULL,
 manifest_hash TEXT NOT NULL,
 chunk_index INTEGER NOT NULL,
 total_chunks INTEGER NOT NULL,
 chunk_hash TEXT NOT NULL,
 chunk_base64 TEXT NOT NULL,
 PRIMARY KEY(workspace_id,transfer_id,chunk_index)
);
CREATE TABLE native_definition_reconciliations (
 operation_id TEXT PRIMARY KEY,
 workspace_id TEXT NOT NULL REFERENCES native_definition_imports(workspace_id) ON DELETE RESTRICT,
 owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 manifest_hash TEXT NOT NULL,
 target_hash TEXT NOT NULL,
 command_hash TEXT NOT NULL,
 source_manifest_json TEXT NOT NULL,
 receipt_json TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_native_definition_reconciliations_workspace ON native_definition_reconciliations(workspace_id);
CREATE TRIGGER native_definition_reconcile_chunk_no_update BEFORE UPDATE ON native_definition_reconcile_chunks
BEGIN SELECT RAISE(ABORT,'native_definition_reconcile_chunk_immutable'); END;
CREATE TRIGGER native_definition_reconcile_chunk_no_delete BEFORE DELETE ON native_definition_reconcile_chunks
BEGIN SELECT RAISE(ABORT,'native_definition_reconcile_chunk_immutable'); END;
CREATE TRIGGER native_definition_reconciliation_no_update BEFORE UPDATE ON native_definition_reconciliations
BEGIN SELECT RAISE(ABORT,'native_definition_reconciliation_immutable'); END;
CREATE TRIGGER native_definition_reconciliation_no_delete BEFORE DELETE ON native_definition_reconciliations
BEGIN SELECT RAISE(ABORT,'native_definition_reconciliation_immutable'); END;
`;
