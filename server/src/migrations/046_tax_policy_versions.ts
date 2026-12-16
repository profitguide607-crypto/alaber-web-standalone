export const taxPolicyVersionsMigration = `
ALTER TABLE tax_settings ADD COLUMN jurisdiction_code TEXT;
ALTER TABLE tax_settings ADD COLUMN tax_treatments_json TEXT NOT NULL DEFAULT '[]';
CREATE TABLE tax_settings_versions (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  display_mode TEXT NOT NULL CHECK(display_mode IN ('none','summary','line')),
  price_mode TEXT NOT NULL CHECK(price_mode IN ('exclusive','inclusive')),
  rounding_mode TEXT NOT NULL CHECK(rounding_mode IN ('half_up','half_even','down','up')),
  rounding_scope TEXT NOT NULL CHECK(rounding_scope IN ('line','document')),
  document_scope_json TEXT NOT NULL,
  tax_types_json TEXT NOT NULL,
  tax_treatments_json TEXT NOT NULL DEFAULT '[]',
  jurisdiction_code TEXT,
  account_mapping_json TEXT NOT NULL,
  effective_from TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision>0),
  updated_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(company_id,effective_from)
);
INSERT INTO tax_settings_versions(
  id,company_id,enabled,display_mode,price_mode,rounding_mode,rounding_scope,
  document_scope_json,tax_types_json,tax_treatments_json,jurisdiction_code,
  account_mapping_json,effective_from,revision,updated_by,updated_at
)
SELECT lower(hex(randomblob(16))),company_id,enabled,display_mode,price_mode,rounding_mode,rounding_scope,
  document_scope_json,tax_types_json,tax_treatments_json,jurisdiction_code,
  account_mapping_json,COALESCE(effective_from,'1970-01-01'),revision,updated_by,updated_at
FROM tax_settings;
CREATE INDEX idx_tax_settings_versions_lookup
  ON tax_settings_versions(company_id,effective_from,revision);
`;
