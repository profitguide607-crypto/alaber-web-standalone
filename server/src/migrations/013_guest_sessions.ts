export const guestSessionsMigration = `
CREATE TABLE guest_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  company_id TEXT NOT NULL,
  warehouse_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY(company_id,warehouse_id) REFERENCES warehouses(company_id,id) ON DELETE RESTRICT
);
CREATE TABLE guest_cart_items (
  guest_session_id TEXT NOT NULL REFERENCES guest_sessions(id) ON DELETE CASCADE,
  variant_id TEXT NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
  quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 100),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(guest_session_id,variant_id)
);
ALTER TABLE orders ADD COLUMN guest_session_id TEXT REFERENCES guest_sessions(id) ON DELETE RESTRICT;
CREATE INDEX idx_guest_sessions_expiry ON guest_sessions(expires_at);
CREATE INDEX idx_guest_orders ON orders(guest_session_id,created_at DESC);
CREATE TRIGGER credit_customer_requires_approval BEFORE UPDATE OF customer_type,credit_status ON customers
WHEN NEW.customer_type='credit' AND (NEW.credit_status<>'approved' OR NOT EXISTS(
 SELECT 1 FROM customer_credit_profiles p WHERE p.customer_id=NEW.id AND p.status='approved'
 AND p.approved_limit_minor>0 AND p.terms_days BETWEEN 1 AND 365))
BEGIN SELECT RAISE(ABORT,'credit customer requires an approved credit profile'); END;
CREATE TRIGGER invoice_draft_validate BEFORE INSERT ON sales_invoices
WHEN NOT EXISTS(SELECT 1 FROM orders o WHERE o.id=NEW.order_id AND o.company_id=NEW.company_id
  AND o.warehouse_id=NEW.warehouse_id AND o.customer_id=NEW.customer_id)
BEGIN SELECT RAISE(ABORT,'invoice must match the source order company, warehouse and customer'); END;
CREATE TRIGGER invoice_status_transition BEFORE UPDATE OF status ON sales_invoices
WHEN NOT ((OLD.status='draft' AND NEW.status='issued')
  OR (OLD.status='issued' AND NEW.status IN ('partially_paid','paid','cancelled'))
  OR (OLD.status='partially_paid' AND NEW.status IN ('paid','cancelled')))
BEGIN SELECT RAISE(ABORT,'invalid invoice status transition'); END;
CREATE TRIGGER invoice_paid_total_validate BEFORE UPDATE OF status,paid_minor ON sales_invoices
WHEN NEW.status IN ('partially_paid','paid') AND NEW.paid_minor<>
  (SELECT COALESCE(sum(amount_minor),0) FROM payment_receipts WHERE invoice_id=NEW.id)
BEGIN SELECT RAISE(ABORT,'invoice paid amount must equal immutable receipts'); END;
CREATE TRIGGER invoice_cancel_paid_validate BEFORE UPDATE OF status ON sales_invoices
WHEN NEW.status='cancelled' AND OLD.paid_minor<>0
BEGIN SELECT RAISE(ABORT,'paid invoices require a separate refund workflow'); END;
CREATE TRIGGER invoice_line_order_match BEFORE INSERT ON sales_invoice_lines
WHEN NOT EXISTS(SELECT 1 FROM sales_invoices i JOIN orders o ON o.id=i.order_id
  JOIN order_items oi ON oi.order_id=o.id AND oi.variant_id=NEW.variant_id
  WHERE i.id=NEW.invoice_id AND oi.sku_snapshot=NEW.sku_snapshot AND oi.quantity=NEW.quantity
    AND oi.unit_price_minor=NEW.unit_price_minor AND o.company_id=i.company_id)
BEGIN SELECT RAISE(ABORT,'invoice line must match an immutable order line'); END;
CREATE TRIGGER payment_amount_validate BEFORE INSERT ON payment_receipts
WHEN NEW.amount_minor>(SELECT total_minor-paid_minor FROM sales_invoices WHERE id=NEW.invoice_id)
BEGIN SELECT RAISE(ABORT,'receipt cannot exceed the outstanding invoice amount'); END;
`;
