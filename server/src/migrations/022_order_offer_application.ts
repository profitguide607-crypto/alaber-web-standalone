export const orderOfferApplicationMigration = `
ALTER TABLE orders ADD COLUMN discount_minor INTEGER NOT NULL DEFAULT 0 CHECK(discount_minor >= 0 AND discount_minor <= subtotal_minor);
ALTER TABLE sales_invoices ADD COLUMN discount_minor INTEGER NOT NULL DEFAULT 0 CHECK(discount_minor >= 0 AND discount_minor <= subtotal_minor);
ALTER TABLE sales_invoices ADD COLUMN gross_subtotal_minor INTEGER NOT NULL DEFAULT 0 CHECK(gross_subtotal_minor >= 0);
CREATE TABLE order_offer_lines (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  offer_id TEXT NOT NULL REFERENCES marketplace_offers(id) ON DELETE RESTRICT,
  discount_minor INTEGER NOT NULL CHECK(discount_minor >= 0),
  currency TEXT NOT NULL CHECK(length(currency)=3),
  funding_party TEXT NOT NULL CHECK(funding_party IN ('retailer','supplier','platform','shared')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE sales_invoice_discount_lines (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES sales_invoices(id) ON DELETE RESTRICT,
  offer_id TEXT NOT NULL REFERENCES marketplace_offers(id) ON DELETE RESTRICT,
  description TEXT NOT NULL,
  discount_minor INTEGER NOT NULL CHECK(discount_minor >= 0),
  currency TEXT NOT NULL CHECK(length(currency)=3),
  funding_party TEXT NOT NULL CHECK(funding_party IN ('retailer','supplier','platform','shared')),
  UNIQUE(invoice_id,offer_id)
);
CREATE INDEX idx_order_offer_lines_order ON order_offer_lines(order_id);
CREATE INDEX idx_invoice_discount_lines_invoice ON sales_invoice_discount_lines(invoice_id);
DROP TRIGGER invoice_issue_validate;
CREATE TRIGGER invoice_issue_validate BEFORE UPDATE OF status ON sales_invoices
WHEN OLD.status='draft' AND NEW.status='issued'
BEGIN
  SELECT CASE WHEN NEW.currency<>(SELECT functional_currency FROM companies WHERE id=NEW.company_id)
    THEN RAISE(ABORT,'invoice currency must equal company functional currency') END;
  SELECT CASE WHEN NEW.journal_entry_id IS NULL OR
    (SELECT status FROM journal_entries WHERE id=NEW.journal_entry_id)<>'posted'
    THEN RAISE(ABORT,'invoice requires a posted journal entry') END;
  SELECT CASE WHEN (SELECT COALESCE(sum(line_total_minor),0) FROM sales_invoice_lines WHERE invoice_id=NEW.id)
    - (SELECT COALESCE(sum(discount_minor),0) FROM sales_invoice_discount_lines WHERE invoice_id=NEW.id)<>NEW.total_minor
    THEN RAISE(ABORT,'invoice total must equal lines less discounts') END;
END;
DROP TRIGGER invoice_header_immutable;
CREATE TRIGGER invoice_header_immutable BEFORE UPDATE ON sales_invoices
WHEN OLD.status<>'draft' AND (
  NEW.company_id<>OLD.company_id OR NEW.warehouse_id<>OLD.warehouse_id OR NEW.customer_id<>OLD.customer_id
  OR NEW.order_id<>OLD.order_id OR NEW.invoice_number<>OLD.invoice_number OR NEW.currency<>OLD.currency
  OR NEW.subtotal_minor<>OLD.subtotal_minor OR NEW.discount_minor<>OLD.discount_minor
  OR NEW.gross_subtotal_minor<>OLD.gross_subtotal_minor
  OR NEW.total_minor<>OLD.total_minor OR NEW.journal_entry_id<>OLD.journal_entry_id)
BEGIN SELECT RAISE(ABORT,'issued invoice financial fields are immutable'); END;
`;
