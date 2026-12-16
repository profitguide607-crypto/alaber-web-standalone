export const nativeDefinitionImportMigration = `
CREATE TABLE native_definition_chunks (
 workspace_id TEXT NOT NULL REFERENCES native_identity_imports(workspace_id) ON DELETE RESTRICT,
 transfer_id TEXT NOT NULL, owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 identity_request_hash TEXT NOT NULL, manifest_hash TEXT NOT NULL,
 chunk_index INTEGER NOT NULL CHECK(chunk_index>=0), total_chunks INTEGER NOT NULL CHECK(total_chunks>0),
 chunk_hash TEXT NOT NULL, chunk_base64 TEXT NOT NULL,
 PRIMARY KEY(workspace_id,transfer_id,chunk_index)
);
CREATE TABLE native_definition_imports (
 workspace_id TEXT PRIMARY KEY REFERENCES native_identity_imports(workspace_id) ON DELETE RESTRICT,
 owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 transfer_id TEXT NOT NULL UNIQUE, manifest_hash TEXT NOT NULL, receipt_json TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TRIGGER native_definition_chunks_no_update BEFORE UPDATE ON native_definition_chunks
BEGIN SELECT RAISE(ABORT,'native_definition_chunk_immutable'); END;
CREATE TRIGGER native_definition_chunks_no_delete BEFORE DELETE ON native_definition_chunks
BEGIN SELECT RAISE(ABORT,'native_definition_chunk_immutable'); END;
CREATE TRIGGER native_definition_imports_no_update BEFORE UPDATE ON native_definition_imports
BEGIN SELECT RAISE(ABORT,'native_definition_import_immutable'); END;
CREATE TRIGGER native_definition_imports_no_delete BEFORE DELETE ON native_definition_imports
BEGIN SELECT RAISE(ABORT,'native_definition_import_immutable'); END;
`;
