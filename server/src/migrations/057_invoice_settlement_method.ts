export const invoiceSettlementMethodMigration = `
ALTER TABLE sales_invoices ADD COLUMN settlement_method TEXT NOT NULL DEFAULT 'unknown'
  CHECK(settlement_method IN ('cash','credit','unknown'));
DROP TRIGGER invoice_header_immutable;
CREATE TRIGGER invoice_header_immutable BEFORE UPDATE ON sales_invoices
WHEN OLD.status<>'draft' AND (
  NEW.company_id<>OLD.company_id OR NEW.warehouse_id<>OLD.warehouse_id OR NEW.customer_id<>OLD.customer_id
  OR NEW.order_id<>OLD.order_id OR NEW.invoice_number<>OLD.invoice_number OR NEW.currency<>OLD.currency
  OR NEW.subtotal_minor<>OLD.subtotal_minor OR NEW.discount_minor<>OLD.discount_minor
  OR NEW.gross_subtotal_minor<>OLD.gross_subtotal_minor OR NEW.total_minor<>OLD.total_minor
  OR NEW.net_subtotal_minor<>OLD.net_subtotal_minor OR NEW.tax_total_minor<>OLD.tax_total_minor
  OR NEW.tax_policy_revision<>OLD.tax_policy_revision OR NEW.tax_price_mode IS NOT OLD.tax_price_mode
  OR NEW.settlement_method<>OLD.settlement_method OR NEW.journal_entry_id<>OLD.journal_entry_id)
BEGIN SELECT RAISE(ABORT,'issued invoice financial fields are immutable'); END;
`;
