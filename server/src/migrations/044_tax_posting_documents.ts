export const taxPostingDocumentsMigration = `
INSERT INTO accounts(id,company_id,code,name_ar,name_en,account_type,normal_balance,parent_account_id,system_key,is_posting)
SELECT c.id||':1400',c.id,'1400','ضريبة المدخلات القابلة للخصم','Recoverable input tax','asset','debit',c.id||':1000','tax:input',1
FROM companies c WHERE NOT EXISTS(SELECT 1 FROM accounts a WHERE a.company_id=c.id AND a.system_key='tax:input');
INSERT INTO accounts(id,company_id,code,name_ar,name_en,account_type,normal_balance,parent_account_id,system_key,is_posting)
SELECT c.id||':2400',c.id,'2400','ضريبة المخرجات المستحقة','Output tax payable','liability','credit',c.id||':2000','tax:output',1
FROM companies c WHERE NOT EXISTS(SELECT 1 FROM accounts a WHERE a.company_id=c.id AND a.system_key='tax:output');
ALTER TABLE sales_invoices ADD COLUMN net_subtotal_minor INTEGER NOT NULL DEFAULT 0 CHECK(net_subtotal_minor>=0);
ALTER TABLE sales_invoices ADD COLUMN tax_total_minor INTEGER NOT NULL DEFAULT 0 CHECK(tax_total_minor>=0);
ALTER TABLE sales_invoices ADD COLUMN tax_policy_revision INTEGER NOT NULL DEFAULT 0 CHECK(tax_policy_revision>=0);
ALTER TABLE sales_invoice_lines ADD COLUMN net_line_total_minor INTEGER NOT NULL DEFAULT 0 CHECK(net_line_total_minor>=0);
ALTER TABLE sales_invoice_lines ADD COLUMN tax_total_minor INTEGER NOT NULL DEFAULT 0 CHECK(tax_total_minor>=0);
ALTER TABLE sales_invoice_lines ADD COLUMN tax_rule_id TEXT REFERENCES tax_rules(id) ON DELETE RESTRICT;
ALTER TABLE sales_invoice_lines ADD COLUMN tax_rate_bps INTEGER CHECK(tax_rate_bps IS NULL OR tax_rate_bps BETWEEN 0 AND 10000);
ALTER TABLE sales_invoice_lines ADD COLUMN tax_treatment TEXT;
UPDATE sales_invoices SET net_subtotal_minor=subtotal_minor WHERE net_subtotal_minor=0;
UPDATE sales_invoice_lines SET net_line_total_minor=line_total_minor WHERE net_line_total_minor=0;
CREATE TABLE sales_invoice_tax_lines (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES sales_invoices(id) ON DELETE RESTRICT,
  invoice_line_id TEXT NOT NULL REFERENCES sales_invoice_lines(id) ON DELETE RESTRICT,
  tax_rule_id TEXT NOT NULL REFERENCES tax_rules(id) ON DELETE RESTRICT,
  code TEXT NOT NULL,
  name_ar TEXT NOT NULL,
  tax_type TEXT NOT NULL,
  treatment TEXT NOT NULL,
  rate_bps INTEGER,
  taxable_base_minor INTEGER NOT NULL CHECK(taxable_base_minor>=0),
  tax_amount_minor INTEGER NOT NULL CHECK(tax_amount_minor>=0),
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_sales_invoice_tax_lines_invoice ON sales_invoice_tax_lines(invoice_id);
DROP TRIGGER invoice_issue_validate;
CREATE TRIGGER invoice_issue_validate BEFORE UPDATE OF status ON sales_invoices
WHEN OLD.status='draft' AND NEW.status='issued'
BEGIN
  SELECT CASE WHEN NEW.currency<>(SELECT functional_currency FROM companies WHERE id=NEW.company_id)
    THEN RAISE(ABORT,'invoice currency must equal company functional currency') END;
  SELECT CASE WHEN NEW.journal_entry_id IS NULL OR (SELECT status FROM journal_entries WHERE id=NEW.journal_entry_id)<>'posted'
    THEN RAISE(ABORT,'invoice requires a posted journal entry') END;
  SELECT CASE WHEN (SELECT COALESCE(sum(line_total_minor+tax_total_minor),0) FROM sales_invoice_lines WHERE invoice_id=NEW.id)
    - (SELECT COALESCE(sum(discount_minor),0) FROM sales_invoice_discount_lines WHERE invoice_id=NEW.id)<>NEW.total_minor
    THEN RAISE(ABORT,'invoice gross total must equal net lines plus tax less discounts') END;
END;
DROP TRIGGER invoice_header_immutable;
CREATE TRIGGER invoice_header_immutable BEFORE UPDATE ON sales_invoices
WHEN OLD.status<>'draft' AND (
  NEW.company_id<>OLD.company_id OR NEW.warehouse_id<>OLD.warehouse_id OR NEW.customer_id<>OLD.customer_id
  OR NEW.order_id<>OLD.order_id OR NEW.invoice_number<>OLD.invoice_number OR NEW.currency<>OLD.currency
  OR NEW.subtotal_minor<>OLD.subtotal_minor OR NEW.total_minor<>OLD.total_minor OR NEW.net_subtotal_minor<>OLD.net_subtotal_minor
  OR NEW.tax_total_minor<>OLD.tax_total_minor OR NEW.tax_policy_revision<>OLD.tax_policy_revision OR NEW.journal_entry_id<>OLD.journal_entry_id)
BEGIN SELECT RAISE(ABORT,'issued invoice financial fields are immutable'); END;
ALTER TABLE inventory_receipts ADD COLUMN net_total_minor INTEGER NOT NULL DEFAULT 0 CHECK(net_total_minor>=0);
ALTER TABLE inventory_receipts ADD COLUMN tax_total_minor INTEGER NOT NULL DEFAULT 0 CHECK(tax_total_minor>=0);
ALTER TABLE inventory_receipts ADD COLUMN gross_total_minor INTEGER NOT NULL DEFAULT 0 CHECK(gross_total_minor>=0);
UPDATE inventory_receipts SET net_total_minor=0,tax_total_minor=0,gross_total_minor=0 WHERE net_total_minor=0;
`;
