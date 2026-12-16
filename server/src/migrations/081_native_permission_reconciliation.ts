export const nativePermissionReconciliationMigration = `
CREATE TABLE native_permission_reconciliations (
 operation_id TEXT PRIMARY KEY,
 workspace_id TEXT NOT NULL REFERENCES native_permission_imports(workspace_id) ON DELETE RESTRICT,
 owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 source_permission_hash TEXT NOT NULL, target_hash TEXT NOT NULL,
 command_hash TEXT NOT NULL, receipt_json TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TRIGGER native_permission_reconciliation_no_update BEFORE UPDATE ON native_permission_reconciliations
BEGIN SELECT RAISE(ABORT,'native_permission_reconciliation_immutable'); END;
CREATE TRIGGER native_permission_reconciliation_no_delete BEFORE DELETE ON native_permission_reconciliations
BEGIN SELECT RAISE(ABORT,'native_permission_reconciliation_immutable'); END;
`;
