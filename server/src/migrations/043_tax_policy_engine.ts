export const taxPolicyEngineMigration = `
CREATE TABLE tax_settings (
  company_id TEXT PRIMARY KEY REFERENCES companies(id) ON DELETE RESTRICT,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  display_mode TEXT NOT NULL DEFAULT 'none' CHECK(display_mode IN ('none','summary','line')),
  price_mode TEXT NOT NULL DEFAULT 'exclusive' CHECK(price_mode IN ('exclusive','inclusive')),
  rounding_mode TEXT NOT NULL DEFAULT 'half_up' CHECK(rounding_mode IN ('half_up','half_even','down','up')),
  rounding_scope TEXT NOT NULL DEFAULT 'line' CHECK(rounding_scope IN ('line','document')),
  document_scope_json TEXT NOT NULL DEFAULT '{"sales":false,"purchases":false,"payments":false,"income":false}',
  tax_types_json TEXT NOT NULL DEFAULT '[]',
  account_mapping_json TEXT NOT NULL DEFAULT '{}',
  effective_from TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
  updated_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE tax_rules (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code TEXT NOT NULL,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL,
  tax_type TEXT NOT NULL CHECK(tax_type IN ('vat','gst','sales','withholding','income','corporate','excise','customs')),
  treatment TEXT NOT NULL CHECK(treatment IN ('standard','zero_rated','exempt','out_of_scope','reverse_charge')),
  scope TEXT NOT NULL CHECK(scope IN ('sales','purchases','imports','payments','income','all')),
  rate_bps INTEGER CHECK(rate_bps IS NULL OR rate_bps BETWEEN 0 AND 10000),
  base TEXT NOT NULL CHECK(base IN ('net','gross','custom')),
  effective_from TEXT NOT NULL,
  effective_to TEXT,
  output_account_id TEXT,
  input_account_id TEXT,
  payable_account_id TEXT,
  source_reference TEXT,
  approval_status TEXT NOT NULL DEFAULT 'draft' CHECK(approval_status IN ('draft','approved','retired')),
  created_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(company_id,code,effective_from),
  FOREIGN KEY(company_id,output_account_id) REFERENCES accounts(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,input_account_id) REFERENCES accounts(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,payable_account_id) REFERENCES accounts(company_id,id) ON DELETE RESTRICT,
  CHECK(effective_to IS NULL OR effective_to>=effective_from),
  CHECK((treatment IN ('exempt','out_of_scope') AND rate_bps IS NULL) OR (treatment NOT IN ('exempt','out_of_scope') AND rate_bps IS NOT NULL))
);
CREATE INDEX idx_tax_rules_lookup ON tax_rules(company_id,tax_type,scope,effective_from,effective_to);
CREATE TABLE tax_settings_audit (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  actor_user_id TEXT REFERENCES users(id) ON DELETE RESTRICT,
  action TEXT NOT NULL,
  before_json TEXT NOT NULL,
  after_json TEXT NOT NULL,
  effective_from TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TRIGGER tax_settings_audit_no_update BEFORE UPDATE ON tax_settings_audit
BEGIN SELECT RAISE(ABORT,'tax settings audit is immutable'); END;
CREATE TRIGGER tax_settings_audit_no_delete BEFORE DELETE ON tax_settings_audit
BEGIN SELECT RAISE(ABORT,'tax settings audit is immutable'); END;
INSERT INTO tax_settings(company_id) SELECT id FROM companies;
`;
