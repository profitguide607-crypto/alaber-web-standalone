// Additive SOURCE migration only. Historical scripts/checksums and approved documents are unchanged.
export const deliveryCheckoutContractMigration = `
ALTER TABLE x7_delivery_methods ADD COLUMN currency TEXT REFERENCES currencies(code);
ALTER TABLE x7_delivery_methods ADD COLUMN service_variant_id TEXT REFERENCES product_variants(id);
ALTER TABLE x7_delivery_methods ADD COLUMN revenue_account_id TEXT REFERENCES accounts(id);
ALTER TABLE x7_delivery_methods ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0);
CREATE TABLE order_delivery_snapshots (
  order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE RESTRICT,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  method_id TEXT NOT NULL REFERENCES x7_delivery_methods(id) ON DELETE RESTRICT,
  order_item_id TEXT NOT NULL UNIQUE REFERENCES order_items(id) ON DELETE RESTRICT,
  service_variant_id TEXT NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
  revenue_account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  label TEXT NOT NULL, currency TEXT NOT NULL REFERENCES currencies(code),
  fee_minor INTEGER NOT NULL CHECK(fee_minor>=0 AND fee_minor<=9007199254740991),
  method_revision INTEGER NOT NULL CHECK(method_revision>0),
  quote_hash TEXT NOT NULL CHECK(length(quote_hash)=64),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TRIGGER order_delivery_snapshot_validate BEFORE INSERT ON order_delivery_snapshots
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM orders o JOIN order_items oi ON oi.order_id=o.id
   JOIN product_variants v ON v.id=oi.variant_id JOIN accounts a ON a.id=NEW.revenue_account_id
   WHERE o.id=NEW.order_id AND o.company_id=NEW.company_id AND o.currency=NEW.currency
    AND oi.id=NEW.order_item_id AND oi.variant_id=NEW.service_variant_id AND v.item_kind='service'
    AND oi.quantity=1 AND oi.line_total_minor=NEW.fee_minor
    AND a.company_id=NEW.company_id AND a.account_type='revenue' AND a.is_posting=1 AND a.is_active=1)
 THEN RAISE(ABORT,'delivery snapshot must match order service and company revenue account') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM x7_delivery_methods d WHERE d.id=NEW.method_id
   AND d.company_id=NEW.company_id AND d.currency=NEW.currency AND d.fee_minor=NEW.fee_minor
   AND d.revision=NEW.method_revision AND d.service_variant_id=NEW.service_variant_id
   AND d.revenue_account_id=NEW.revenue_account_id AND d.name=NEW.label AND d.active=1 AND d.kind='flat')
 THEN RAISE(ABORT,'delivery snapshot must match currently approved method') END;
END;
CREATE TRIGGER order_delivery_snapshot_immutable_update BEFORE UPDATE ON order_delivery_snapshots
BEGIN SELECT RAISE(ABORT,'delivery snapshot is immutable'); END;
CREATE TRIGGER order_delivery_snapshot_immutable_delete BEFORE DELETE ON order_delivery_snapshots
BEGIN SELECT RAISE(ABORT,'delivery snapshot cannot be deleted'); END;
CREATE TRIGGER delivery_order_item_immutable_update BEFORE UPDATE ON order_items
WHEN EXISTS(SELECT 1 FROM order_delivery_snapshots d WHERE d.order_item_id=OLD.id)
BEGIN SELECT RAISE(ABORT,'delivery order item is immutable'); END;
CREATE TRIGGER delivery_order_item_immutable_delete BEFORE DELETE ON order_items
WHEN EXISTS(SELECT 1 FROM order_delivery_snapshots d WHERE d.order_item_id=OLD.id)
BEGIN SELECT RAISE(ABORT,'delivery order item cannot be deleted'); END;
CREATE TRIGGER invoice_tax_detail_insert_draft BEFORE INSERT ON sales_invoice_tax_lines
WHEN (SELECT status FROM sales_invoices WHERE id=NEW.invoice_id)<>'draft'
 OR NOT EXISTS(SELECT 1 FROM sales_invoice_lines WHERE id=NEW.invoice_line_id AND invoice_id=NEW.invoice_id)
BEGIN SELECT RAISE(ABORT,'tax details require a matching draft invoice line'); END;
CREATE TRIGGER invoice_tax_detail_update_draft BEFORE UPDATE ON sales_invoice_tax_lines
WHEN (SELECT status FROM sales_invoices WHERE id=OLD.invoice_id)<>'draft'
 OR (SELECT status FROM sales_invoices WHERE id=NEW.invoice_id)<>'draft'
 OR NOT EXISTS(SELECT 1 FROM sales_invoice_lines WHERE id=NEW.invoice_line_id AND invoice_id=NEW.invoice_id)
BEGIN SELECT RAISE(ABORT,'issued invoice tax details are immutable'); END;
CREATE TRIGGER invoice_tax_detail_delete_draft BEFORE DELETE ON sales_invoice_tax_lines
WHEN (SELECT status FROM sales_invoices WHERE id=OLD.invoice_id)<>'draft'
BEGIN SELECT RAISE(ABORT,'issued invoice tax details cannot be deleted'); END;
-- Old invoices/returns are not rewritten. New lines use issued NET snapshots;
-- source allocation computes exact cumulative shares with BigInt, SQL caps totals.
DROP TRIGGER sales_return_line_validate;
CREATE TRIGGER sales_return_line_validate BEFORE INSERT ON sales_return_lines
WHEN NOT EXISTS(SELECT 1 FROM sales_returns r
 JOIN sales_invoices i ON i.id=r.invoice_id JOIN sales_invoice_lines l ON l.invoice_id=i.id
 WHERE r.id=NEW.sales_return_id AND l.id=NEW.invoice_line_id AND l.variant_id=NEW.variant_id
 AND i.tax_price_mode IS NOT NULL
 AND NEW.quantity<=l.quantity-(SELECT COALESCE(sum(quantity),0) FROM sales_return_lines WHERE invoice_line_id=l.id)
 AND NEW.amount_minor<=l.net_line_total_minor-(SELECT COALESCE(sum(amount_minor),0) FROM sales_return_lines WHERE invoice_line_id=l.id))
BEGIN SELECT RAISE(ABORT,'return line must match issued net snapshot and remaining quantity/value'); END;
`;
