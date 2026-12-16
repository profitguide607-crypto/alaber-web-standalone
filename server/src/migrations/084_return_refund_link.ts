// Round 79 (LEGACY-R23-03 phase B). Additive only: no backfill, no rewrite of 015 or 065.
// Two nullable link columns + two partial unique indexes keep "refund without a return" legal
// (backward compatible) while forbidding a second refund on the same return artifact.
export const returnRefundLinkMigration = `
ALTER TABLE customer_refund_requests ADD COLUMN customer_return_request_id TEXT REFERENCES customer_return_requests(id) ON DELETE RESTRICT;
ALTER TABLE customer_refund_requests ADD COLUMN sales_return_id TEXT REFERENCES sales_returns(id) ON DELETE RESTRICT;
ALTER TABLE customer_return_request_decisions ADD COLUMN idempotency_key TEXT;
CREATE UNIQUE INDEX refund_one_per_return_request ON customer_refund_requests(customer_return_request_id)
 WHERE customer_return_request_id IS NOT NULL;
CREATE UNIQUE INDEX refund_one_per_sales_return ON customer_refund_requests(sales_return_id)
 WHERE sales_return_id IS NOT NULL;
CREATE UNIQUE INDEX review_idempotency_once ON customer_return_request_decisions(request_id,idempotency_key)
 WHERE idempotency_key IS NOT NULL;
CREATE TRIGGER refund_return_link_validate BEFORE INSERT ON customer_refund_requests
WHEN NEW.customer_return_request_id IS NOT NULL OR NEW.sales_return_id IS NOT NULL
BEGIN
 SELECT RAISE(ABORT,'refund return link requires matching fulfilled decision in the same company and invoice')
 WHERE NEW.customer_return_request_id IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM customer_return_requests q
  JOIN customer_return_request_decisions d ON d.request_id=q.id AND d.state='fulfilled'
  JOIN sales_returns r ON r.id=d.sales_return_id AND r.company_id=q.company_id
  JOIN sales_invoices i ON i.id=r.invoice_id AND i.company_id=q.company_id AND i.order_id=q.order_id
  WHERE q.id=NEW.customer_return_request_id AND q.company_id=NEW.company_id AND i.id=NEW.invoice_id
  AND (NEW.sales_return_id IS NULL OR d.sales_return_id=NEW.sales_return_id));
 SELECT RAISE(ABORT,'refund return link requires matching fulfilled decision in the same company and invoice')
 WHERE NEW.customer_return_request_id IS NULL AND NOT EXISTS(
  SELECT 1 FROM sales_returns r JOIN sales_invoices i ON i.id=r.invoice_id AND i.company_id=r.company_id
  WHERE r.id=NEW.sales_return_id AND r.company_id=NEW.company_id AND i.id=NEW.invoice_id);
END;
`;
