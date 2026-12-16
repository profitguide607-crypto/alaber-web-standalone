export const nativePermissionImportMigration = `
INSERT INTO permissions(id,code,description) VALUES
 ('perm-native-orders-create','orders:create','Create owned orders'),
 ('perm-native-screen-bank-accounts','screen:bank-accounts','Bank accounts screen'),
 ('perm-native-screen-customers','screen:customers','Customers screen'),
 ('perm-native-screen-local-data','screen:local-data','Local data screen');
CREATE TABLE native_permission_imports (
 workspace_id TEXT PRIMARY KEY REFERENCES native_definition_imports(workspace_id) ON DELETE RESTRICT,
 owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 operation_id TEXT NOT NULL UNIQUE, request_hash TEXT NOT NULL,
 identity_request_hash TEXT NOT NULL, definition_manifest_hash TEXT NOT NULL,
 plan_json TEXT NOT NULL, receipt_json TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TRIGGER native_permission_imports_no_update BEFORE UPDATE ON native_permission_imports
BEGIN SELECT RAISE(ABORT,'native_permission_import_immutable'); END;
CREATE TRIGGER native_permission_imports_no_delete BEFORE DELETE ON native_permission_imports
BEGIN SELECT RAISE(ABORT,'native_permission_import_immutable'); END;
`;
