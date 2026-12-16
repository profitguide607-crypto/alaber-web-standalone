import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { returnRefundLinkMigration } from '../dist/migrations/084_return_refund_link.js';
import { customerReturnIntakeMigration } from '../dist/migrations/075_customer_return_intake.js';
import { CustomerRefundsService } from '../dist/accounting/customer-refunds.service.js';
import { CustomerReturnService } from '../dist/commerce/customer-return.service.js';
import { customerReturnProjection } from '../dist/commerce/customer-return-projection.js';

// Minimal schema-only dependencies for 065 + 075 + 084. No business rows are created
// by the migrations themselves, and no order/invoice/journal is produced here.
const refundBase = `
CREATE TABLE companies(id TEXT PRIMARY KEY);
CREATE TABLE users(id TEXT PRIMARY KEY);
CREATE TABLE currencies(code TEXT PRIMARY KEY);
CREATE TABLE customers(id TEXT PRIMARY KEY);
CREATE TABLE accounts(id TEXT PRIMARY KEY,company_id TEXT,account_type TEXT,is_active INT,is_posting INT,system_key TEXT,currency_mode TEXT);
CREATE TABLE bank_accounts(ledger_account_id TEXT,company_id TEXT,is_active INT);
CREATE TABLE wallet_accounts(ledger_account_id TEXT,company_id TEXT,is_active INT);
CREATE TABLE account_currency_support(account_id TEXT,company_id TEXT,currency TEXT,is_active INT);
CREATE TABLE orders(id TEXT PRIMARY KEY,company_id TEXT,user_id TEXT,guest_session_id TEXT,status TEXT,sales_invoice_id TEXT,warehouse_id TEXT,cost_center_id TEXT);
CREATE TABLE customer_order_receipts(order_id TEXT,company_id TEXT,created_at TEXT);
CREATE TABLE warehouses(id TEXT PRIMARY KEY,company_id TEXT,cost_center_id TEXT);
CREATE TABLE sales_invoices(id TEXT PRIMARY KEY,order_id TEXT,company_id TEXT,warehouse_id TEXT,customer_id TEXT,currency TEXT,total_minor INT,paid_minor INT);
CREATE TABLE sales_returns(id TEXT PRIMARY KEY,invoice_id TEXT,company_id TEXT,return_number TEXT,amount_minor INT,customer_credit_minor INT);
CREATE TABLE guest_sessions(id TEXT PRIMARY KEY);
CREATE TABLE journal_entries(id TEXT PRIMARY KEY);
CREATE TABLE payment_intents(id TEXT PRIMARY KEY,invoice_id TEXT);
CREATE TABLE customer_payment_proofs(id TEXT PRIMARY KEY,invoice_id TEXT,status TEXT);
CREATE TABLE idempotency_records(scope TEXT,idempotency_key TEXT,request_hash TEXT,response_json TEXT);
CREATE TABLE audit_log(id TEXT PRIMARY KEY,actor_user_id TEXT,action TEXT,entity_type TEXT,entity_id TEXT,metadata_json TEXT);
CREATE TABLE failed_delivery_closures(id TEXT PRIMARY KEY,company_id TEXT,order_id TEXT,invoice_id TEXT,request_hash TEXT,reason TEXT,
 expected_paid_minor INT,customer_credit_minor INT,stock_reversal_journal_id TEXT,advance_release_journal_id TEXT,actor_id TEXT,created_at TEXT);
CREATE TABLE customer_refund_requests(id TEXT PRIMARY KEY,company_id TEXT NOT NULL,invoice_id TEXT NOT NULL,customer_id TEXT NOT NULL,
 currency TEXT NOT NULL,amount_minor INT NOT NULL,asset_account_id TEXT NOT NULL,reason TEXT NOT NULL,actor_id TEXT NOT NULL,
 request_hash TEXT NOT NULL,created_at TEXT);
CREATE TABLE customer_refund_events(id TEXT PRIMARY KEY,request_id TEXT,kind TEXT,note TEXT,evidence_reference TEXT,actor_id TEXT,journal_entry_id TEXT,created_at TEXT);
CREATE TABLE customer_refund_payout_references(company_id TEXT,asset_account_id TEXT,evidence_reference TEXT,request_id TEXT,
 PRIMARY KEY(company_id,asset_account_id,evidence_reference));
CREATE VIEW invoice_aftercare_balances AS SELECT id AS invoice_id,company_id,currency,total_minor AS outstanding_minor,
 total_minor AS credit_created_minor,0 AS refunded_minor,0 AS reserved_minor,NULL AS failure_closure_id FROM sales_invoices;
`;
const base = () => { const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys=ON;'); db.exec(refundBase); db.exec(customerReturnIntakeMigration); db.exec(returnRefundLinkMigration); return db; };

const seed = (db, company = 'c1') => {
  db.prepare('INSERT INTO companies(id) VALUES(?)').run(company);
  if (company !== 'c2') db.prepare('INSERT INTO companies(id) VALUES(?)').run('c2');
  db.prepare("INSERT INTO users(id) VALUES('u1')").run();
  db.prepare("INSERT INTO currencies(code) VALUES('YER')").run();
  db.prepare("INSERT INTO customers(id) VALUES('cu1')").run();
  db.prepare("INSERT INTO accounts(id,company_id,account_type,is_active,is_posting,system_key,currency_mode) VALUES('a1',?,'asset',1,1,'cash','single')").run(company);
  db.prepare("INSERT INTO orders(id,company_id,user_id,status,sales_invoice_id,warehouse_id) VALUES('o1',?,'u1','delivered','i1','w1')").run(company);
  db.prepare("INSERT INTO customer_order_receipts(order_id,company_id,created_at) VALUES('o1',?,'2026-11-20T00:00:00.000Z')").run(company);
  db.prepare("INSERT INTO warehouses(id,company_id) VALUES('w1',?)").run(company);
  db.prepare("INSERT INTO sales_invoices(id,order_id,company_id,warehouse_id,customer_id,currency,total_minor,paid_minor) VALUES('i1','o1',?,'w1','cu1','YER',1000,1000)").run(company);
  db.prepare("INSERT INTO sales_returns(id,invoice_id,company_id,return_number,amount_minor,customer_credit_minor) VALUES('r1','i1',?,'SR-001',300,300)").run(company);
  // second invoice+return for the "different invoice / different company" cases
  db.prepare("INSERT INTO orders(id,company_id,user_id,status,sales_invoice_id,warehouse_id) VALUES('o2',?,'u1','delivered','i2','w1')").run(company);
  db.prepare("INSERT INTO customer_order_receipts(order_id,company_id,created_at) VALUES('o2',?,'2026-11-20T00:00:00.000Z')").run(company);
  db.prepare("INSERT INTO sales_invoices(id,order_id,company_id,warehouse_id,customer_id,currency,total_minor,paid_minor) VALUES('i2','o2',?,'w1','cu1','YER',500,500)").run(company);
  db.prepare("INSERT INTO sales_returns(id,invoice_id,company_id,return_number,amount_minor,customer_credit_minor) VALUES('r2','i2',?,'SR-002',100,100)").run(company);
};
const request = (db, id = 'q1', company = 'c1') => {
  db.prepare(`INSERT INTO customer_return_requests(id,company_id,order_id,user_id,principal_key,reason,manual_policy_review)
    VALUES(?,?,'o1','u1','user:u1','منتج تالف او مخالف',0)`).run(id, company);
  return id;
};
const decision = (db, requestId, salesReturnId = 'r1', state = 'fulfilled', key = null, revision = 1) => {
  db.prepare(`INSERT INTO customer_return_request_decisions(id,request_id,revision,state,note,actor_id,sales_return_id,idempotency_key)
    VALUES(?,?,?,?,'مراجعة موثقة لطلب الارجاع','u1',?,?)`)
    .run('d-' + requestId + '-' + state + '-' + revision, requestId, revision, state, state === 'fulfilled' ? salesReturnId : null, key);
};
const refund = (db, id, { company = 'c1', invoice = 'i1', requestId = null, salesReturnId = null } = {}) => {
  db.prepare(`INSERT INTO customer_refund_requests(id,company_id,invoice_id,customer_id,currency,amount_minor,asset_account_id,reason,actor_id,request_hash,customer_return_request_id,sales_return_id)
    VALUES(?,?,?,'cu1','YER',100,'a1','استرداد رصيد العميل بعد المرتجع','u1','h',?,?)`).run(id, company, invoice, requestId, salesReturnId);
};

test('084 keeps an unlinked refund legal (backward compatible) and rejects a second refund on the same return request', () => {
  const db = base();
  try {
    seed(db); request(db); decision(db, 'q1');
    refund(db, 'x1');
    refund(db, 'x2');
    assert.equal(db.prepare('SELECT count(*) n FROM customer_refund_requests').get().n, 2);
    refund(db, 'x3', { requestId: 'q1' });
    assert.throws(() => refund(db, 'x4', { requestId: 'q1' }), /UNIQUE|constraint/i);
    assert.equal(db.prepare('SELECT count(*) n FROM customer_refund_requests').get().n, 3);
  } finally { db.close(); }
});

test('084 rejects a second refund on the same sales return and a duplicate review idempotency key', () => {
  const db = base();
  try {
    seed(db); request(db); decision(db, 'q1');
    refund(db, 'y1', { salesReturnId: 'r1' });
    assert.throws(() => refund(db, 'y2', { salesReturnId: 'r1' }), /UNIQUE|constraint/i);
    decision(db, 'q1', 'r1', 'reviewing', 'key-1', 2);
    const again = () => db.prepare(`INSERT INTO customer_return_request_decisions(id,request_id,revision,state,note,actor_id,sales_return_id,idempotency_key)
      VALUES('dd',?,3,'reviewing','مراجعة موثقة لطلب الارجاع','u1',NULL,'key-1')`).run('q1');
    assert.throws(again, /UNIQUE|constraint/i);
    assert.equal(db.prepare('SELECT count(*) n FROM customer_return_request_decisions').get().n, 2);
  } finally { db.close(); }
});

test('084 trigger rejects a cross-company link and a link to an unfulfilled request', () => {
  const db = base();
  try {
    seed(db); request(db);
    decision(db, 'q1', 'r1', 'reviewing');
    assert.throws(() => refund(db, 'z1', { requestId: 'q1' }), /fulfilled decision/i);
    // a request from another company cannot be linked from this company's refund
    assert.throws(() => refund(db, 'z2', { company: 'c2', requestId: 'q1' }), /fulfilled decision/i);
    assert.throws(() => refund(db, 'z3', { company: 'c1', salesReturnId: 'r2' }), /fulfilled decision/i);
    assert.equal(db.prepare('SELECT count(*) n FROM customer_refund_requests').get().n, 0);
  } finally { db.close(); }
});

const refundService = (db) => new CustomerRefundsService({ get database() { return db; } },
  { assertCompanyPermission() {}, assertWarehouseCostCenterAccess() {}, accountId: () => 'cc', postEntryInTransaction() {}, audit() {} });

test('refund service link guard: unlinked is a no-op, mismatched links conflict without writes', () => {
  const db = base();
  try {
    seed(db); request(db); decision(db, 'q1');
    const service = refundService(db);
    const link = (a, b) => service.returnLink('c1', 'i1', 'o1', a, b);
    assert.equal(link(undefined, undefined), undefined);
    assert.equal(link('q1', 'r1'), undefined);
    assert.equal(link(undefined, 'r1'), undefined);
    assert.throws(() => link('q1', 'r2'), /differs|not in this invoice/i);
    assert.throws(() => link(undefined, 'r2'), /not in this invoice/i);
    assert.throws(() => link('nope', undefined), /not fulfilled/i);
    assert.equal(db.prepare('SELECT count(*) n FROM customer_refund_requests').get().n, 0);
  } finally { db.close(); }
});

const returnService = (db) => new CustomerReturnService({ get database() { return db; } },
  { assertCompanyPermission() {}, audit() {} });

test('review idempotency: same key + same body replays with no write, same key + different body conflicts', () => {
  const db = base();
  try {
    seed(db); request(db);
    const service = returnService(db);
    const first = service.review('u1', 'c1', 'q1', { state: 'reviewing', note: 'قيد المراجعة من الادارة', expectedRevision: 0, idempotencyKey: 'idem-0001' });
    assert.equal(first.revision, 1);
    const count = () => db.prepare('SELECT count(*) n FROM customer_return_request_decisions').get().n;
    const replay = service.review('u1', 'c1', 'q1', { state: 'reviewing', note: 'قيد المراجعة من الادارة', expectedRevision: 99, idempotencyKey: 'idem-0001' });
    assert.equal(replay.revision, 1);
    assert.equal(count(), 1);
    assert.throws(() => service.review('u1', 'c1', 'q1', { state: 'rejected', note: 'رفض الطلب لعدم الاهلية', expectedRevision: 99, idempotencyKey: 'idem-0001' }), /different details/i);
    assert.equal(count(), 1);
    // without a key today's contract holds: the CAS revision must match exactly
    assert.throws(() => service.review('u1', 'c1', 'q1', { state: 'rejected', note: 'رفض الطلب لعدم الاهلية', expectedRevision: 99 }), /changed or closed/i);
    assert.equal(service.review('u1', 'c1', 'q1', { state: 'rejected', note: 'رفض الطلب لعدم الاهلية', expectedRevision: 1 }).revision, 2);
    assert.throws(() => service.review('u1', 'c1', 'q1', { state: 'reviewing', note: 'قيد المراجعة من الادارة', expectedRevision: 2 }), /changed or closed/i);
    assert.equal(count(), 2);
  } finally { db.close(); }
});

test('projection adds sales return number and refund state without changing existing fields', () => {
  const db = base();
  try {
    seed(db); request(db); decision(db, 'q1');
    db.prepare(`INSERT INTO customer_return_policy_snapshots(order_id,company_id,received_at,deadline_at,hours,version)
      VALUES('o1','c1','2026-11-20T00:00:00.000Z','2026-11-21T00:00:00.000Z',24,'customer-intake-v1')`).run();
    const none = customerReturnProjection(db, 'o1');
    assert.equal(none.sales_return_number, 'SR-001');
    assert.equal(none.refund_state, 'none');
    assert.equal(none.customer_return_policy.version, 'customer-intake-v1');
    refund(db, 'p1', { requestId: 'q1', salesReturnId: 'r1' });
    assert.equal(customerReturnProjection(db, 'o1').refund_state, 'requested');
    db.prepare("INSERT INTO customer_refund_events(id,request_id,kind,note,actor_id,created_at) VALUES('e1','p1','posted','صرف نقدي موثق بالمرجع','u1','2026-11-24T00:00:00.000Z')").run();
    const posted = customerReturnProjection(db, 'o1');
    assert.equal(posted.refund_state, 'posted');
    assert.equal(posted.owner_account_id, 'u1');
    assert.equal(posted.customer_received_at, '2026-11-20T00:00:00.000Z');
  } finally { db.close(); }
});

// ================= ROUND-80-ISOLATION =================
// Three separate company-isolation relations, exercised by DIRECT DB inserts so the
// 084 trigger is the only guard in play (no service-layer validation can mask a gap).
const seedBoth = (db) => {
  seed(db); // company c1: o1/i1/r1 (+ o2/i2/r2) and c2 already registered
  db.prepare("INSERT INTO users(id) VALUES('u2')").run();
  db.prepare("INSERT INTO customers(id) VALUES('cu2')").run();
  db.prepare("INSERT INTO accounts(id,company_id,account_type,is_active,is_posting,system_key,currency_mode) VALUES('a2','c2','asset',1,1,'cash','single')").run();
  db.prepare("INSERT INTO warehouses(id,company_id) VALUES('w2','c2')").run();
  db.prepare("INSERT INTO orders(id,company_id,user_id,status,sales_invoice_id,warehouse_id) VALUES('ob1','c2','u2','delivered','ib1','w2')").run();
  db.prepare("INSERT INTO customer_order_receipts(order_id,company_id,created_at) VALUES('ob1','c2','2026-11-20T00:00:00.000Z')").run();
  db.prepare("INSERT INTO sales_invoices(id,order_id,company_id,warehouse_id,customer_id,currency,total_minor,paid_minor) VALUES('ib1','ob1','c2','w2','cu2','YER',900,900)").run();
  db.prepare("INSERT INTO sales_returns(id,invoice_id,company_id,return_number,amount_minor,customer_credit_minor) VALUES('rb1','ib1','c2','SR-B1',200,200)").run();
  db.prepare("INSERT INTO customer_return_requests(id,company_id,order_id,user_id,principal_key,reason,manual_policy_review) VALUES('qb1','c2','ob1','u2','user:u2','منتج تالف او مخالف',0)").run();
  db.prepare("INSERT INTO customer_return_request_decisions(id,request_id,revision,state,note,actor_id,sales_return_id) VALUES('db1','qb1',1,'fulfilled','مراجعة موثقة لطلب الارجاع','u2','rb1')").run();
};

test('isolation (a): a refund of company A cannot link a return request that belongs to company B', () => {
  const db = base();
  try {
    seedBoth(db);
    assert.throws(() => refund(db, 'iso-a', { company: 'c1', requestId: 'qb1' }), /fulfilled decision/i);
    assert.equal(db.prepare('SELECT count(*) n FROM customer_refund_requests').get().n, 0, 'no row may be written');
    // the same link from its own company is accepted, so the rejection is about the company, not the request
    refund(db, 'iso-a-ok', { company: 'c2', invoice: 'ib1', requestId: 'qb1' });
    assert.equal(db.prepare('SELECT count(*) n FROM customer_refund_requests').get().n, 1);
  } finally { db.close(); }
});

test('isolation (b): a refund of company A cannot link a sales return that belongs to company B', () => {
  const db = base();
  try {
    seedBoth(db);
    assert.throws(() => refund(db, 'iso-b', { company: 'c1', salesReturnId: 'rb1' }), /fulfilled decision/i);
    assert.equal(db.prepare('SELECT count(*) n FROM customer_refund_requests').get().n, 0, 'no row may be written');
    refund(db, 'iso-b-ok', { company: 'c2', invoice: 'ib1', salesReturnId: 'rb1' });
    assert.equal(db.prepare('SELECT count(*) n FROM customer_refund_requests').get().n, 1);
  } finally { db.close(); }
});

test('isolation (c): both links set, but the sales return does not belong to the request order invoice', () => {
  const db = base();
  try {
    seedBoth(db);
    request(db); decision(db, 'q1', 'r1');            // request q1 -> invoice i1 -> return r1
    // r2 is a real return of the same company, but of invoice i2, i.e. not the request's invoice
    assert.throws(() => refund(db, 'iso-c', { company: 'c1', requestId: 'q1', salesReturnId: 'r2' }), /fulfilled decision/i);
    assert.equal(db.prepare('SELECT count(*) n FROM customer_refund_requests').get().n, 0, 'no row may be written');
    refund(db, 'iso-c-ok', { company: 'c1', requestId: 'q1', salesReturnId: 'r1' });
    assert.equal(db.prepare('SELECT count(*) n FROM customer_refund_requests').get().n, 1);
  } finally { db.close(); }
});

test('isolation (c) is also enforced upstream: a fulfilled decision cannot bind a return of another invoice', () => {
  const db = base();
  try {
    seedBoth(db);
    request(db);
    // 075 return_decision_document_scope (lines 35-39) refuses to create such a decision at all,
    // so an inconsistent (request, document) pair can never reach 084 in the first place.
    assert.throws(() => decision(db, 'q1', 'r2'), /Return document differs from request|FOREIGN KEY|constraint/i);
    assert.equal(db.prepare("SELECT count(*) n FROM customer_return_request_decisions WHERE request_id='q1'").get().n, 0, 'no decision may be written for q1');
  } finally { db.close(); }
});

test('Q5: a valid link surfaces the authoritative document number, never null', () => {
  const db = base();
  try {
    seed(db); request(db); decision(db, 'q1');
    assert.equal(customerReturnProjection(db, 'o1').sales_return_number, 'SR-001');
    refund(db, 'n1', { requestId: 'q1', salesReturnId: 'r1' });
    const projected = customerReturnProjection(db, 'o1');
    assert.notEqual(projected.sales_return_number, null);
    assert.equal(projected.sales_return_number, 'SR-001');
  } finally { db.close(); }
});

test('Q7: refund_state comes from the event stream, so uncertain is an explicit state', () => {
  const db = base();
  try {
    seed(db); request(db); decision(db, 'q1');
    refund(db, 'u1r', { requestId: 'q1', salesReturnId: 'r1' });
    assert.equal(customerReturnProjection(db, 'o1').refund_state, 'requested');
    db.prepare("INSERT INTO customer_refund_events(id,request_id,kind,note,actor_id,created_at) VALUES('ue1','u1r','uncertain','تحويل غير مؤكد بانتظار المراجعة','u1','2026-11-24T00:00:00.000Z')").run();
    assert.equal(customerReturnProjection(db, 'o1').refund_state, 'uncertain');
    db.prepare("INSERT INTO customer_refund_events(id,request_id,kind,note,evidence_reference,actor_id,created_at) VALUES('ue2','u1r','not_sent','لم يُرسل المبلغ ولم يُخصم','REF-1','u1','2026-11-24T00:01:00.000Z')").run();
    assert.equal(customerReturnProjection(db, 'o1').refund_state, 'not_sent');
  } finally { db.close(); }
});
