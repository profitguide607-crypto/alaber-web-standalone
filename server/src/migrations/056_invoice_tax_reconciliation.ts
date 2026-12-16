export const invoiceTaxReconciliationMigration = `
ALTER TABLE sales_invoices ADD COLUMN tax_price_mode TEXT
  CHECK(tax_price_mode IS NULL OR tax_price_mode IN ('exclusive','inclusive'));
DROP TRIGGER invoice_issue_validate;
CREATE TRIGGER invoice_issue_validate BEFORE UPDATE OF status ON sales_invoices
WHEN OLD.status='draft' AND NEW.status='issued'
BEGIN
  SELECT CASE WHEN NEW.currency<>(SELECT functional_currency FROM companies WHERE id=NEW.company_id)
    THEN RAISE(ABORT,'invoice currency must equal company functional currency') END;
  SELECT CASE WHEN NEW.journal_entry_id IS NULL OR
    (SELECT status FROM journal_entries WHERE id=NEW.journal_entry_id)<>'posted'
    THEN RAISE(ABORT,'invoice requires a posted journal entry') END;
  SELECT CASE WHEN NEW.tax_price_mode IS NULL
    THEN RAISE(ABORT,'invoice requires a tax price mode snapshot') END;
  SELECT CASE WHEN (SELECT COALESCE(sum(line_total_minor),0) FROM sales_invoice_lines WHERE invoice_id=NEW.id)<>NEW.gross_subtotal_minor
    THEN RAISE(ABORT,'invoice subtotal must equal immutable invoice lines') END;
  SELECT CASE WHEN (SELECT COALESCE(sum(discount_minor),0) FROM sales_invoice_discount_lines WHERE invoice_id=NEW.id)<>NEW.discount_minor
    THEN RAISE(ABORT,'invoice discounts must reconcile to discount lines') END;
  SELECT CASE WHEN (SELECT COALESCE(sum(net_line_total_minor),0) FROM sales_invoice_lines WHERE invoice_id=NEW.id)<>NEW.net_subtotal_minor
    THEN RAISE(ABORT,'invoice net subtotal must equal net invoice lines') END;
  SELECT CASE WHEN (SELECT COALESCE(sum(tax_total_minor),0) FROM sales_invoice_lines WHERE invoice_id=NEW.id)<>NEW.tax_total_minor
    THEN RAISE(ABORT,'invoice tax total must equal invoice line taxes') END;
  SELECT CASE WHEN (SELECT COALESCE(sum(tax_amount_minor),0) FROM sales_invoice_tax_lines WHERE invoice_id=NEW.id)<>NEW.tax_total_minor
    THEN RAISE(ABORT,'invoice tax detail must equal invoice tax total') END;
  SELECT CASE WHEN NEW.total_minor<>NEW.gross_subtotal_minor-NEW.discount_minor+
    CASE WHEN NEW.tax_price_mode='exclusive' THEN NEW.tax_total_minor ELSE 0 END
    THEN RAISE(ABORT,'invoice total does not reconcile with price mode, discount and tax') END;
  SELECT CASE WHEN (SELECT COALESCE(sum(net_line_total_minor+tax_total_minor),0) FROM sales_invoice_lines WHERE invoice_id=NEW.id)<>NEW.total_minor
    THEN RAISE(ABORT,'invoice total must equal net lines plus tax') END;
END;
DROP TRIGGER invoice_header_immutable;
CREATE TRIGGER invoice_header_immutable BEFORE UPDATE ON sales_invoices
WHEN OLD.status<>'draft' AND (
  NEW.company_id<>OLD.company_id OR NEW.warehouse_id<>OLD.warehouse_id OR NEW.customer_id<>OLD.customer_id
  OR NEW.order_id<>OLD.order_id OR NEW.invoice_number<>OLD.invoice_number OR NEW.currency<>OLD.currency
  OR NEW.subtotal_minor<>OLD.subtotal_minor OR NEW.discount_minor<>OLD.discount_minor
  OR NEW.gross_subtotal_minor<>OLD.gross_subtotal_minor OR NEW.total_minor<>OLD.total_minor
  OR NEW.net_subtotal_minor<>OLD.net_subtotal_minor OR NEW.tax_total_minor<>OLD.tax_total_minor
  OR NEW.tax_policy_revision<>OLD.tax_policy_revision OR NEW.tax_price_mode IS NOT OLD.tax_price_mode
  OR NEW.journal_entry_id<>OLD.journal_entry_id)
BEGIN SELECT RAISE(ABORT,'issued invoice financial fields are immutable'); END;
`;
