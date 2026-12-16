export const manualSalesSourceMigration = `
ALTER TABLE orders ADD COLUMN source_type TEXT NOT NULL DEFAULT 'store_order'
  CHECK(source_type IN ('store_order','manual_admin'));
ALTER TABLE sales_invoices ADD COLUMN source_type TEXT NOT NULL DEFAULT 'store_order'
  CHECK(source_type IN ('store_order','manual_admin'));
CREATE INDEX idx_sales_invoice_source_date ON sales_invoices(company_id,source_type,issued_at DESC);
DROP TRIGGER invoice_draft_validate;
CREATE TRIGGER invoice_draft_validate BEFORE INSERT ON sales_invoices
WHEN NOT EXISTS(SELECT 1 FROM orders o WHERE o.id=NEW.order_id AND o.company_id=NEW.company_id
  AND o.warehouse_id=NEW.warehouse_id AND o.customer_id=NEW.customer_id
  AND o.source_type=NEW.source_type)
BEGIN SELECT RAISE(ABORT,'invoice must match the source order company, warehouse, customer and source type'); END;
DROP TRIGGER invoice_line_order_match;
CREATE TRIGGER invoice_line_order_match BEFORE INSERT ON sales_invoice_lines
WHEN (SELECT source_type FROM sales_invoices WHERE id=NEW.invoice_id)='store_order'
  AND NOT EXISTS(SELECT 1 FROM sales_invoices i JOIN orders o ON o.id=i.order_id
    JOIN order_items oi ON oi.order_id=o.id AND oi.variant_id=NEW.variant_id
    WHERE i.id=NEW.invoice_id AND oi.sku_snapshot=NEW.sku_snapshot AND oi.quantity=NEW.quantity
      AND oi.unit_price_minor=NEW.unit_price_minor AND o.company_id=i.company_id)
BEGIN SELECT RAISE(ABORT,'store invoice line must match an immutable order line'); END;
`;
