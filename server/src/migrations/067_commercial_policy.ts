// Additive only: preserve all previously applied migration fingerprints.
export const commercialPolicyMigration = `
CREATE TABLE company_accounting_policies (
 company_id TEXT PRIMARY KEY REFERENCES companies(id) ON DELETE RESTRICT,
 fiscal_starts_on TEXT NOT NULL,
 fiscal_ends_on TEXT NOT NULL,
 accounting_basis TEXT NOT NULL CHECK(accounting_basis='accrual'),
 inventory_method TEXT NOT NULL CHECK(inventory_method='weighted_average'),
 revision INTEGER NOT NULL CHECK(revision>0),
 updated_by TEXT NOT NULL REFERENCES users(id),
 updated_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 CHECK(length(fiscal_starts_on)=10 AND length(fiscal_ends_on)=10 AND fiscal_starts_on<fiscal_ends_on)
);
CREATE TRIGGER company_accounting_policy_no_delete BEFORE DELETE ON company_accounting_policies
BEGIN SELECT RAISE(ABORT,'accounting policy history must remain available'); END;
ALTER TABLE sales_invoices ADD COLUMN tax_display_mode TEXT NOT NULL DEFAULT 'summary'
 CHECK(tax_display_mode IN ('none','summary','line'));
CREATE TRIGGER invoice_tax_display_immutable BEFORE UPDATE OF tax_display_mode ON sales_invoices
WHEN OLD.status<>'draft' AND NEW.tax_display_mode<>OLD.tax_display_mode
BEGIN SELECT RAISE(ABORT,'issued invoice tax display is immutable'); END;
CREATE TRIGGER approved_tax_rule_immutable BEFORE UPDATE ON tax_rules
WHEN OLD.approval_status<>'draft'
BEGIN SELECT RAISE(ABORT,'approved tax rules are immutable; add a dated version'); END;
CREATE TRIGGER approved_tax_rule_no_delete BEFORE DELETE ON tax_rules
WHEN OLD.approval_status<>'draft'
BEGIN SELECT RAISE(ABORT,'approved tax rule history cannot be deleted'); END;
`;
