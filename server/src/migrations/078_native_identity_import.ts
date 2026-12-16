export const nativeIdentityImportMigration = `
CREATE TABLE native_identity_imports (
  workspace_id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  operation_id TEXT NOT NULL UNIQUE,
  request_hash TEXT NOT NULL,
  source_scopes_json TEXT NOT NULL,
  receipt_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TRIGGER native_identity_imports_no_update BEFORE UPDATE ON native_identity_imports
BEGIN SELECT RAISE(ABORT,'native_identity_import_immutable'); END;
CREATE TRIGGER native_identity_imports_no_delete BEFORE DELETE ON native_identity_imports
BEGIN SELECT RAISE(ABORT,'native_identity_import_immutable'); END;
`;
