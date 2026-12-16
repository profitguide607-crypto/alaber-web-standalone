export const salesInvoicesMigration = `
CREATE TABLE sales_invoices (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  warehouse_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE RESTRICT,
  invoice_number TEXT NOT NULL,
  currency TEXT NOT NULL CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
  subtotal_minor INTEGER NOT NULL CHECK(subtotal_minor>=0),
  total_minor INTEGER NOT NULL CHECK(total_minor=subtotal_minor),
  paid_minor INTEGER NOT NULL DEFAULT 0 CHECK(paid_minor>=0 AND paid_minor<=total_minor),
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','issued','partially_paid','paid','cancelled')),
  journal_entry_id TEXT REFERENCES journal_entries(id) ON DELETE RESTRICT,
  issued_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(company_id,invoice_number), UNIQUE(company_id,id),
  FOREIGN KEY(company_id,warehouse_id) REFERENCES warehouses(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,customer_id) REFERENCES customers(company_id,id) ON DELETE RESTRICT
);
CREATE TABLE sales_invoice_lines (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES sales_invoices(id) ON DELETE RESTRICT,
  variant_id TEXT NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
  sku_snapshot TEXT NOT NULL,
  description_snapshot TEXT NOT NULL,
  item_kind TEXT NOT NULL CHECK(item_kind IN ('stock','service','bundle')),
  quantity INTEGER NOT NULL CHECK(quantity>0),
  unit_price_minor INTEGER NOT NULL CHECK(unit_price_minor>=0),
  line_total_minor INTEGER NOT NULL CHECK(line_total_minor=quantity*unit_price_minor)
);
CREATE TABLE sales_invoice_stock_lines (
  id TEXT PRIMARY KEY,
  invoice_line_id TEXT NOT NULL REFERENCES sales_invoice_lines(id) ON DELETE RESTRICT,
  component_variant_id TEXT NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
  quantity INTEGER NOT NULL CHECK(quantity>0),
  unit_cost_minor INTEGER NOT NULL CHECK(unit_cost_minor>=0),
  total_cost_minor INTEGER NOT NULL CHECK(total_cost_minor=quantity*unit_cost_minor),
  warehouse_id TEXT NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT
);
CREATE TRIGGER invoice_stock_insert_draft BEFORE INSERT ON sales_invoice_stock_lines
WHEN (SELECT i.status FROM sales_invoice_lines l JOIN sales_invoices i ON i.id=l.invoice_id
  WHERE l.id=NEW.invoice_line_id)<>'draft'
BEGIN SELECT RAISE(ABORT,'invoice stock lines require a draft invoice'); END;
CREATE TRIGGER invoice_stock_update_draft BEFORE UPDATE ON sales_invoice_stock_lines
WHEN (SELECT i.status FROM sales_invoice_lines l JOIN sales_invoices i ON i.id=l.invoice_id
  WHERE l.id=OLD.invoice_line_id)<>'draft'
BEGIN SELECT RAISE(ABORT,'issued invoice stock lines are immutable'); END;
CREATE TRIGGER invoice_stock_delete_draft BEFORE DELETE ON sales_invoice_stock_lines
WHEN (SELECT i.status FROM sales_invoice_lines l JOIN sales_invoices i ON i.id=l.invoice_id
  WHERE l.id=OLD.invoice_line_id)<>'draft'
BEGIN SELECT RAISE(ABORT,'issued invoice stock lines are immutable'); END;
CREATE INDEX idx_sales_invoice_customer_date ON sales_invoices(company_id,customer_id,issued_at DESC);
CREATE INDEX idx_sales_invoice_status_date ON sales_invoices(company_id,status,issued_at DESC);
CREATE TRIGGER invoice_line_insert_draft BEFORE INSERT ON sales_invoice_lines
WHEN (SELECT status FROM sales_invoices WHERE id=NEW.invoice_id)<>'draft'
BEGIN SELECT RAISE(ABORT,'invoice lines can only be added to a draft'); END;
CREATE TRIGGER invoice_line_update_draft BEFORE UPDATE ON sales_invoice_lines
WHEN (SELECT status FROM sales_invoices WHERE id=OLD.invoice_id)<>'draft'
BEGIN SELECT RAISE(ABORT,'issued invoice lines are immutable'); END;
CREATE TRIGGER invoice_line_delete_draft BEFORE DELETE ON sales_invoice_lines
WHEN (SELECT status FROM sales_invoices WHERE id=OLD.invoice_id)<>'draft'
BEGIN SELECT RAISE(ABORT,'issued invoice lines are immutable'); END;
CREATE TRIGGER invoice_issue_validate BEFORE UPDATE OF status ON sales_invoices
WHEN OLD.status='draft' AND NEW.status='issued'
BEGIN
  SELECT CASE WHEN NEW.currency<>(SELECT functional_currency FROM companies WHERE id=NEW.company_id)
    THEN RAISE(ABORT,'invoice currency must equal company functional currency') END;
  SELECT CASE WHEN NEW.journal_entry_id IS NULL OR
    (SELECT status FROM journal_entries WHERE id=NEW.journal_entry_id)<>'posted'
    THEN RAISE(ABORT,'invoice requires a posted journal entry') END;
  SELECT CASE WHEN (SELECT COALESCE(sum(line_total_minor),0) FROM sales_invoice_lines WHERE invoice_id=NEW.id)<>NEW.total_minor
    THEN RAISE(ABORT,'invoice total must equal invoice lines') END;
END;
CREATE TRIGGER invoice_header_immutable BEFORE UPDATE ON sales_invoices
WHEN OLD.status<>'draft' AND (
  NEW.company_id<>OLD.company_id OR NEW.warehouse_id<>OLD.warehouse_id OR NEW.customer_id<>OLD.customer_id
  OR NEW.order_id<>OLD.order_id OR NEW.invoice_number<>OLD.invoice_number OR NEW.currency<>OLD.currency
  OR NEW.subtotal_minor<>OLD.subtotal_minor OR NEW.total_minor<>OLD.total_minor OR NEW.journal_entry_id<>OLD.journal_entry_id)
BEGIN SELECT RAISE(ABORT,'issued invoice financial fields are immutable'); END;
CREATE TRIGGER invoice_delete_draft BEFORE DELETE ON sales_invoices
WHEN OLD.status<>'draft'
BEGIN SELECT RAISE(ABORT,'issued invoices cannot be deleted'); END;
CREATE TABLE payment_receipts (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  invoice_id TEXT NOT NULL REFERENCES sales_invoices(id) ON DELETE RESTRICT,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  receipt_number TEXT NOT NULL,
  method TEXT NOT NULL CHECK(method IN ('cash','bank_transfer','card','online','other')),
  currency TEXT NOT NULL CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
  amount_minor INTEGER NOT NULL CHECK(amount_minor>0),
  journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL,
  received_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(company_id,receipt_number), UNIQUE(company_id,idempotency_key)
);
CREATE TRIGGER payment_receipt_validate BEFORE INSERT ON payment_receipts
WHEN NOT EXISTS(SELECT 1 FROM sales_invoices i JOIN journal_entries j ON j.id=NEW.journal_entry_id
  WHERE i.id=NEW.invoice_id AND i.company_id=NEW.company_id AND i.customer_id=NEW.customer_id
    AND i.currency=NEW.currency AND i.status IN ('issued','partially_paid') AND j.status='posted'
    AND j.company_id=NEW.company_id AND j.currency=NEW.currency)
BEGIN SELECT RAISE(ABORT,'receipt must match an issued invoice and posted journal'); END;
CREATE TRIGGER payment_receipt_immutable_update BEFORE UPDATE ON payment_receipts
BEGIN SELECT RAISE(ABORT,'payment receipts are immutable; post a contra receipt'); END;
CREATE TRIGGER payment_receipt_immutable_delete BEFORE DELETE ON payment_receipts
BEGIN SELECT RAISE(ABORT,'payment receipts cannot be deleted'); END;
CREATE TRIGGER invoice_cancel_requires_reversal BEFORE UPDATE OF status ON sales_invoices
WHEN NEW.status='cancelled' AND OLD.status<>'draft'
  AND NOT EXISTS(SELECT 1 FROM journal_reversals r WHERE r.original_entry_id=OLD.journal_entry_id)
BEGIN SELECT RAISE(ABORT,'invoice cancellation requires a posted contra entry'); END;
ALTER TABLE inventory_movements ADD COLUMN journal_entry_id TEXT REFERENCES journal_entries(id) ON DELETE RESTRICT;
ALTER TABLE orders ADD COLUMN customer_id TEXT REFERENCES customers(id) ON DELETE RESTRICT;
ALTER TABLE orders ADD COLUMN sales_invoice_id TEXT REFERENCES sales_invoices(id) ON DELETE RESTRICT;
`;
