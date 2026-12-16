export const customerReturnIntakeMigration=`
CREATE TABLE customer_return_policy_snapshots(
 order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE RESTRICT,
 company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
 received_at TEXT NOT NULL,deadline_at TEXT NOT NULL,hours INTEGER NOT NULL CHECK(hours=24),
 version TEXT NOT NULL CHECK(version='customer-intake-v1')
);
CREATE TABLE customer_return_requests(
 id TEXT PRIMARY KEY,company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
 order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
 user_id TEXT REFERENCES users(id) ON DELETE RESTRICT,
 guest_session_id TEXT REFERENCES guest_sessions(id) ON DELETE RESTRICT,
 principal_key TEXT NOT NULL,reason TEXT NOT NULL CHECK(length(reason) BETWEEN 3 AND 500),
 manual_policy_review INTEGER NOT NULL CHECK(manual_policy_review IN(0,1)),
 created_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 CHECK((user_id IS NOT NULL AND guest_session_id IS NULL) OR (user_id IS NULL AND guest_session_id IS NOT NULL)),
 UNIQUE(company_id,order_id,principal_key)
);
CREATE INDEX customer_return_requests_scope ON customer_return_requests(company_id,order_id);
CREATE TABLE customer_return_request_decisions(
 id TEXT PRIMARY KEY,request_id TEXT NOT NULL REFERENCES customer_return_requests(id) ON DELETE RESTRICT,
 revision INTEGER NOT NULL CHECK(revision>0),state TEXT NOT NULL CHECK(state IN('reviewing','rejected','fulfilled')),
 note TEXT NOT NULL CHECK(length(note) BETWEEN 3 AND 500),actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 sales_return_id TEXT REFERENCES sales_returns(id) ON DELETE RESTRICT,
 created_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 CHECK((state='fulfilled' AND sales_return_id IS NOT NULL) OR(state<>'fulfilled' AND sales_return_id IS NULL)),
 UNIQUE(request_id,revision)
);
CREATE TRIGGER return_intake_order_scope BEFORE INSERT ON customer_return_requests
WHEN NOT EXISTS(SELECT 1 FROM orders o JOIN customer_order_receipts r ON r.order_id=o.id AND r.company_id=o.company_id
 WHERE o.id=NEW.order_id AND o.company_id=NEW.company_id AND o.status='delivered'
 AND ((NEW.user_id IS NOT NULL AND o.user_id=NEW.user_id AND NEW.principal_key='user:'||NEW.user_id)
 OR(NEW.guest_session_id IS NOT NULL AND o.guest_session_id=NEW.guest_session_id AND NEW.principal_key='guest:'||NEW.guest_session_id)))
BEGIN SELECT RAISE(ABORT,'Return request owner, receipt and company must match');END;
CREATE TRIGGER return_decision_document_scope BEFORE INSERT ON customer_return_request_decisions
WHEN NEW.state='fulfilled' AND NOT EXISTS(SELECT 1 FROM customer_return_requests q
 JOIN sales_invoices i ON i.order_id=q.order_id AND i.company_id=q.company_id
 JOIN sales_returns r ON r.invoice_id=i.id AND r.company_id=q.company_id WHERE q.id=NEW.request_id AND r.id=NEW.sales_return_id)
BEGIN SELECT RAISE(ABORT,'Return document differs from request');END;
CREATE TRIGGER return_intake_no_update BEFORE UPDATE ON customer_return_requests BEGIN SELECT RAISE(ABORT,'Return intake immutable');END;
CREATE TRIGGER return_intake_no_delete BEFORE DELETE ON customer_return_requests BEGIN SELECT RAISE(ABORT,'Return intake immutable');END;
CREATE TRIGGER return_decision_no_update BEFORE UPDATE ON customer_return_request_decisions BEGIN SELECT RAISE(ABORT,'Return decision immutable');END;
CREATE TRIGGER return_decision_no_delete BEFORE DELETE ON customer_return_request_decisions BEGIN SELECT RAISE(ABORT,'Return decision immutable');END;
CREATE TRIGGER return_policy_no_update BEFORE UPDATE ON customer_return_policy_snapshots BEGIN SELECT RAISE(ABORT,'Return policy snapshot immutable');END;
CREATE TRIGGER return_policy_no_delete BEFORE DELETE ON customer_return_policy_snapshots BEGIN SELECT RAISE(ABORT,'Return policy snapshot immutable');END;
`;
