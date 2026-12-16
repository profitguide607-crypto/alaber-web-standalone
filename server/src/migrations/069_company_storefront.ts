// Additive presentation-only migration. Existing 001–068 remain unchanged.
export const companyStorefrontMigration = `CREATE TABLE company_storefront_settings (
 company_id TEXT PRIMARY KEY REFERENCES companies(id),
 revision INTEGER NOT NULL CHECK(revision > 0),
 settings_json TEXT NOT NULL,
 updated_by TEXT NOT NULL REFERENCES users(id),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);`;
