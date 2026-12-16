// Source only; never rewrite an issued document or a previous migration.
export const aftercareSettlementMigration = `
CREATE TABLE failed_delivery_closures (
 id TEXT PRIMARY KEY,company_id TEXT NOT NULL REFERENCES companies(id),
 order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),invoice_id TEXT NOT NULL UNIQUE REFERENCES sales_invoices(id),
 request_hash TEXT NOT NULL,reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 10 AND 1000),
 expected_paid_minor INTEGER NOT NULL CHECK(expected_paid_minor>=0),
 customer_credit_minor INTEGER NOT NULL CHECK(customer_credit_minor=expected_paid_minor),
 stock_reversal_journal_id TEXT REFERENCES journal_entries(id),advance_release_journal_id TEXT REFERENCES journal_entries(id),
 actor_id TEXT NOT NULL REFERENCES users(id),created_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TRIGGER failed_closure_validate BEFORE INSERT ON failed_delivery_closures
WHEN NOT EXISTS(SELECT 1 FROM orders o JOIN sales_invoices i ON i.id=o.sales_invoice_id
 JOIN order_recognition_policies p ON p.order_id=o.id AND p.company_id=o.company_id
 WHERE o.id=NEW.order_id AND o.company_id=NEW.company_id AND i.id=NEW.invoice_id
 AND i.paid_minor=NEW.expected_paid_minor AND p.recognized_at IS NULL AND o.status='shipped'
 AND NOT EXISTS(SELECT 1 FROM customer_order_receipts WHERE order_id=o.id)
 AND EXISTS(SELECT 1 FROM shipments s WHERE s.order_id=o.id AND s.company_id=o.company_id AND s.status='delivery_failed'))
BEGIN SELECT RAISE(ABORT,'failed delivery closure requires unrecognized shipped invoice and failed shipment'); END;
CREATE TRIGGER failed_closure_no_update BEFORE UPDATE ON failed_delivery_closures BEGIN SELECT RAISE(ABORT,'closure is immutable'); END;
CREATE TRIGGER failed_closure_no_delete BEFORE DELETE ON failed_delivery_closures BEGIN SELECT RAISE(ABORT,'closure cannot be deleted'); END;
CREATE TABLE customer_refund_requests (
 id TEXT PRIMARY KEY,company_id TEXT NOT NULL REFERENCES companies(id),invoice_id TEXT NOT NULL REFERENCES sales_invoices(id),
 customer_id TEXT NOT NULL REFERENCES customers(id),currency TEXT NOT NULL REFERENCES currencies(code),
 amount_minor INTEGER NOT NULL CHECK(amount_minor>0 AND amount_minor<=9007199254740991),
 asset_account_id TEXT NOT NULL REFERENCES accounts(id),reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 10 AND 1000),
 actor_id TEXT NOT NULL REFERENCES users(id),request_hash TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE customer_refund_events (
 id TEXT PRIMARY KEY,request_id TEXT NOT NULL REFERENCES customer_refund_requests(id),
 kind TEXT NOT NULL CHECK(kind IN ('uncertain','posted','not_sent')),
 note TEXT NOT NULL CHECK(length(trim(note)) BETWEEN 10 AND 1000),
 evidence_reference TEXT,actor_id TEXT NOT NULL REFERENCES users(id),journal_entry_id TEXT REFERENCES journal_entries(id),
 created_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 CHECK((kind='posted' AND journal_entry_id IS NOT NULL AND evidence_reference IS NOT NULL) OR (kind<>'posted' AND journal_entry_id IS NULL))
);
CREATE UNIQUE INDEX refund_one_terminal_event ON customer_refund_events(request_id) WHERE kind IN ('posted','not_sent');
CREATE UNIQUE INDEX refund_journal_once ON customer_refund_events(journal_entry_id) WHERE journal_entry_id IS NOT NULL;
CREATE TABLE customer_refund_payout_references (
 company_id TEXT NOT NULL REFERENCES companies(id),asset_account_id TEXT NOT NULL REFERENCES accounts(id),
 evidence_reference TEXT NOT NULL,request_id TEXT NOT NULL UNIQUE REFERENCES customer_refund_requests(id),
 PRIMARY KEY(company_id,asset_account_id,evidence_reference)
);
CREATE TRIGGER refund_request_no_update BEFORE UPDATE ON customer_refund_requests BEGIN SELECT RAISE(ABORT,'refund request is immutable'); END;
CREATE TRIGGER refund_request_no_delete BEFORE DELETE ON customer_refund_requests BEGIN SELECT RAISE(ABORT,'refund request cannot be deleted'); END;
CREATE TRIGGER refund_event_no_update BEFORE UPDATE ON customer_refund_events BEGIN SELECT RAISE(ABORT,'refund event is immutable'); END;
CREATE TRIGGER refund_event_no_delete BEFORE DELETE ON customer_refund_events BEGIN SELECT RAISE(ABORT,'refund event cannot be deleted'); END;
CREATE TRIGGER refund_reference_no_update BEFORE UPDATE ON customer_refund_payout_references BEGIN SELECT RAISE(ABORT,'payout reference is immutable'); END;
CREATE TRIGGER refund_reference_no_delete BEFORE DELETE ON customer_refund_payout_references BEGIN SELECT RAISE(ABORT,'payout reference cannot be deleted'); END;
CREATE VIEW invoice_aftercare_balances AS
SELECT i.id AS invoice_id,i.company_id,i.currency,
 CASE WHEN f.id IS NOT NULL THEN 0 ELSE MAX(0,i.total_minor-i.paid_minor-
  COALESCE((SELECT sum(r.amount_minor-r.customer_credit_minor) FROM sales_returns r WHERE r.invoice_id=i.id),0)) END AS outstanding_minor,
 COALESCE(f.customer_credit_minor,0)+COALESCE((SELECT sum(r.customer_credit_minor) FROM sales_returns r WHERE r.invoice_id=i.id),0) AS credit_created_minor,
 COALESCE((SELECT sum(q.amount_minor) FROM customer_refund_requests q WHERE q.invoice_id=i.id AND
  EXISTS(SELECT 1 FROM customer_refund_events e WHERE e.request_id=q.id AND e.kind='posted')),0) AS refunded_minor,
 COALESCE((SELECT sum(q.amount_minor) FROM customer_refund_requests q WHERE q.invoice_id=i.id AND
  NOT EXISTS(SELECT 1 FROM customer_refund_events e WHERE e.request_id=q.id AND e.kind IN ('posted','not_sent'))),0) AS reserved_minor,
 f.id AS failure_closure_id
 FROM sales_invoices i LEFT JOIN failed_delivery_closures f ON f.invoice_id=i.id;
CREATE TRIGGER refund_request_credit_validate BEFORE INSERT ON customer_refund_requests
WHEN NOT EXISTS(SELECT 1 FROM invoice_aftercare_balances b JOIN sales_invoices i ON i.id=b.invoice_id
 JOIN accounts a ON a.id=NEW.asset_account_id AND a.company_id=NEW.company_id
 WHERE i.id=NEW.invoice_id AND i.company_id=NEW.company_id AND i.customer_id=NEW.customer_id AND i.currency=NEW.currency
 AND a.is_active=1 AND a.is_posting=1 AND a.account_type='asset'
 AND NEW.amount_minor<=b.credit_created_minor-b.refunded_minor-b.reserved_minor)
BEGIN SELECT RAISE(ABORT,'refund exceeds unreserved invoice customer credit'); END;
CREATE TRIGGER payment_receipt_aftercare_guard BEFORE INSERT ON payment_receipts
WHEN EXISTS(SELECT 1 FROM failed_delivery_closures WHERE invoice_id=NEW.invoice_id)
 OR EXISTS(SELECT 1 FROM customer_refund_requests q WHERE q.invoice_id=NEW.invoice_id AND
  NOT EXISTS(SELECT 1 FROM customer_refund_events e WHERE e.request_id=q.id AND e.kind='not_sent'))
 OR NEW.amount_minor>(SELECT outstanding_minor FROM invoice_aftercare_balances WHERE invoice_id=NEW.invoice_id)
BEGIN SELECT RAISE(ABORT,'invoice closed or refund unresolved or collection exceeds effective balance'); END;
CREATE TRIGGER receipt_aftercare_guard BEFORE INSERT ON customer_order_receipts
WHEN EXISTS(SELECT 1 FROM failed_delivery_closures WHERE order_id=NEW.order_id)
BEGIN SELECT RAISE(ABORT,'closed failed delivery cannot be received'); END;
CREATE TRIGGER return_aftercare_guard BEFORE INSERT ON sales_returns
WHEN EXISTS(SELECT 1 FROM failed_delivery_closures WHERE invoice_id=NEW.invoice_id)
BEGIN SELECT RAISE(ABORT,'failed delivery closure already released this invoice'); END;
CREATE TRIGGER closed_order_guard BEFORE UPDATE OF status ON orders
WHEN EXISTS(SELECT 1 FROM failed_delivery_closures f WHERE f.order_id=OLD.id) AND NEW.status<>'cancelled'
BEGIN SELECT RAISE(ABORT,'failed delivery cannot be reopened'); END;
CREATE TRIGGER payment_intent_aftercare_guard BEFORE INSERT ON payment_intents
WHEN EXISTS(SELECT 1 FROM failed_delivery_closures WHERE invoice_id=NEW.invoice_id)
 OR (SELECT outstanding_minor FROM invoice_aftercare_balances WHERE invoice_id=NEW.invoice_id)<=0
 OR EXISTS(SELECT 1 FROM customer_refund_requests q WHERE q.invoice_id=NEW.invoice_id AND NOT EXISTS(
 SELECT 1 FROM customer_refund_events e WHERE e.request_id=q.id AND e.kind='not_sent'))
BEGIN SELECT RAISE(ABORT,'closed or credit-refund invoice cannot start a payment intent'); END;
CREATE TRIGGER refund_event_validate BEFORE INSERT ON customer_refund_events
WHEN NOT EXISTS(SELECT 1 FROM customer_refund_requests q WHERE q.id=NEW.request_id
 AND (NEW.kind='uncertain' OR NEW.actor_id<>q.actor_id)
 AND (NEW.kind<>'posted' OR EXISTS(SELECT 1 FROM journal_entries j WHERE j.id=NEW.journal_entry_id
  AND j.company_id=q.company_id AND j.currency=q.currency AND j.status='posted'
  AND j.source_type='customer_refund' AND j.source_id=q.id)))
BEGIN SELECT RAISE(ABORT,'refund terminal decision requires independent reviewer and matching posted journal'); END;
`;
