export const nativeIdentityReconciliationMigration = `
CREATE TABLE native_identity_reconciliations (
 operation_id TEXT PRIMARY KEY,
 workspace_id TEXT NOT NULL REFERENCES native_identity_imports(workspace_id) ON DELETE RESTRICT,
 owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 identity_request_hash TEXT NOT NULL,
 target_hash TEXT NOT NULL,
 command_hash TEXT NOT NULL,
 receipt_json TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TRIGGER native_identity_reconciliation_no_update BEFORE UPDATE ON native_identity_reconciliations
BEGIN SELECT RAISE(ABORT,'native_identity_reconciliation_immutable'); END;
CREATE TRIGGER native_identity_reconciliation_no_delete BEFORE DELETE ON native_identity_reconciliations
BEGIN SELECT RAISE(ABORT,'native_identity_reconciliation_immutable'); END;
`;
