// Round 87 / LEGACY-R23-03 — direct coverage for CustomerRefundsService.event (debt from R85/R86).
// Only caller in product: aftercare.controller.ts:29 → POST companies/:companyId/orders/:orderId/aftercare/refunds/:refundId/events
// Real Nest container + real migrated SQLite + real JWT + real role-admin grants. No service stub.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { app, request } from './api-http-fixture.mjs';
import { DatabaseService } from '../dist/database.service.js';
import { CustomerRefundsService } from '../dist/accounting/customer-refunds.service.js';
import { grantCompanyRole } from './company-role-fixtures.mjs';

const C1 = 'company-1', C2 = 'company-2';
const db = app.get(DatabaseService).database;
const refunds = app.get(CustomerRefundsService);

const acc = (company, key) => {
  const row = db.prepare('SELECT id FROM accounts WHERE company_id=? AND system_key=?').get(company, key);
  if (!row) throw new Error('missing account ' + company + '/' + key);
  return row.id;
};
for (const c of [C1, C2]) db.prepare("UPDATE companies SET functional_currency='YER' WHERE id=?").run(c);

// Pre-existing rows (order / receipt / invoice / journal / line) are seeded directly, same proven
// pattern as rounds/085-086: the subject here is the refund-event contract, not checkout pricing.
const scope = (suffix, company, ownerId) => {
  const w = db.prepare('SELECT id FROM warehouses WHERE company_id=? AND is_default=1').get(company).id;
  const order = 'r87ev-order-' + suffix, invoice = 'r87ev-invoice-' + suffix, line = 'r87ev-line-' + suffix;
  db.prepare('INSERT INTO products(id,sku,slug,name_ar,status) VALUES(?,?,?,?,?)')
    .run('r87ev-prod-' + suffix, 'R87EV-' + suffix, 'r87ev-' + suffix, 'منتج اختبار R87EV', 'active');
  db.prepare("INSERT INTO product_variants(id,product_id,sku,name,item_kind) VALUES(?,?,?,?,'stock')")
    .run('r87ev-var-' + suffix, 'r87ev-prod-' + suffix, 'R87EV-V-' + suffix, 'R87EV variant');
  let customer = db.prepare('SELECT id FROM customers WHERE company_id=? AND user_id=?').get(company, ownerId)?.id;
  if (!customer) {
    customer = 'r87ev-cust-' + suffix;
    db.prepare("INSERT INTO customers(id,company_id,user_id,customer_type,display_name,receivable_account_id) VALUES(?,?,?,'cash',?,?)")
      .run(customer, company, ownerId, 'R87EV Customer ' + suffix, acc(company, 'receivables'));
  }
  db.prepare("INSERT INTO orders(id,company_id,user_id,order_number,address_snapshot,status,currency,subtotal_minor,total_minor,idempotency_key,warehouse_id,customer_id,source_type) VALUES(?,?,?,?,'{}','delivered','YER',1000,1000,?,?,?,'manual_admin')")
    .run(order, company, ownerId, 'R87EV-' + suffix.toUpperCase(), 'r87ev-key-' + suffix, w, customer);
  db.prepare("INSERT INTO journal_entries(id,company_id,entry_number,currency,occurred_at,description,status) VALUES(?,?,?,'YER','2026-11-25T00:00:00.000Z','قيد إصدار فاتورة R87EV','draft')")
    .run('r87ev-je-' + suffix, company, 'JE-R87EV-' + suffix.toUpperCase());
  db.prepare("INSERT INTO journal_lines(id,journal_entry_id,company_id,account_id,description,debit_minor,credit_minor) VALUES(?,?,?,?,'قبض نقدي',1000,0)")
    .run('r87ev-dl-' + suffix, 'r87ev-je-' + suffix, company, acc(company, 'cash'));
  db.prepare("INSERT INTO journal_lines(id,journal_entry_id,company_id,account_id,description,debit_minor,credit_minor) VALUES(?,?,?,?,'إيراد مبيعات',0,1000)")
    .run('r87ev-cl-' + suffix, 'r87ev-je-' + suffix, company, acc(company, 'sales'));
  db.prepare('UPDATE journal_entries SET status=? WHERE id=?').run('posted', 'r87ev-je-' + suffix);
  db.prepare("INSERT INTO sales_invoices(id,company_id,warehouse_id,customer_id,order_id,invoice_number,currency,subtotal_minor,total_minor,paid_minor,status,discount_minor,gross_subtotal_minor,source_type,net_subtotal_minor,tax_total_minor,tax_policy_revision,tax_price_mode,settlement_method,tax_display_mode,journal_entry_id) VALUES(?,?,?,?,?,?,'YER',1000,1000,1000,'draft',0,1000,'manual_admin',1000,0,0,'exclusive','cash','summary',?)")
    .run(invoice, company, w, customer, order, 'R87EV-INV-' + suffix.toUpperCase(), 'r87ev-je-' + suffix);
  db.prepare("INSERT INTO sales_invoice_lines(id,invoice_id,variant_id,sku_snapshot,description_snapshot,item_kind,quantity,unit_price_minor,line_total_minor,net_line_total_minor,tax_total_minor) VALUES(?,?,?,?,?,'stock',2,500,1000,1000,0)")
    .run(line, invoice, 'r87ev-var-' + suffix, 'R87EV-V-' + suffix, 'منتج اختبار R87EV');
  db.prepare("UPDATE sales_invoices SET status='issued' WHERE id=?").run(invoice);
  db.prepare('UPDATE orders SET sales_invoice_id=? WHERE id=?').run(invoice, order);
  db.prepare("INSERT INTO customer_order_receipts(order_id,company_id,mode,created_at) VALUES(?,?,'paid','2026-11-25T00:00:00.000Z')").run(order, company);
  return { order, invoice, line };
};

const register = async (email, displayName) => {
  const res = await request('/auth/register', { method: 'POST', body: JSON.stringify({ email, displayName, password: 'secure-password-123' }) });
  if (res.response.status !== 201) throw new Error('register ' + email + ' → ' + res.response.status + ' ' + JSON.stringify(res.body));
  return { token: res.body.accessToken, id: db.prepare('SELECT id FROM users WHERE email=?').get(email).id };
};
const status = (e) => (typeof e?.getStatus === 'function' ? e.getStatus() : e?.status);

const owner = await register('r87ev-owner@example.test', 'R87EV Owner');
// two independent reviewers: `posted`/`not_sent` require actor_id != request actor_id (service :95)
const reviewerA = await register('r87ev-reviewer-a@example.test', 'R87EV Reviewer A');
const reviewerB = await register('r87ev-reviewer-b@example.test', 'R87EV Reviewer B');
const outsider = await register('r87ev-outsider@example.test', 'R87EV Outsider');
for (const u of [reviewerA, reviewerB]) grantCompanyRole(db, u.id, 'role-admin', C1);
grantCompanyRole(db, outsider.id, 'role-admin', C2); // admin of ANOTHER company only

const P = scope('p', C1, owner.id); // posted case
const N = scope('n', C1, owner.id); // not_sent case
const X = scope('x', C1, owner.id); // cross-company target
const O = scope('o', C2, owner.id); // a real order in company-2

const ACC1 = acc(C1, 'cash');
// A refund can only be reserved against real customer credit, so each order first gets one
// authoritative sales return through the real HTTP endpoint (same proven path as R85 evidence).
const auth = { authorization: `Bearer ${reviewerA.token}` };
const salesReturn = async (invoiceId, key, lineId) => {
  const res = await request(`/companies/${C1}/invoices/${invoiceId}/returns`, {
    method: 'POST', headers: { ...auth, 'idempotency-key': key },
    body: JSON.stringify({ reason: 'مرتجع موثق ينشئ رصيدًا للعميل قبل الاسترداد', lines: [{ invoiceLineId: lineId, quantity: 1 }] })
  });
  if (res.response.status >= 400) throw new Error('sales return ' + invoiceId + ' → ' + res.response.status + ' ' + JSON.stringify(res.body));
  return res.body;
};
await salesReturn(P.invoice, 'r87ev-sales-return-key-p-0001', P.line);
await salesReturn(N.invoice, 'r87ev-sales-return-key-n-0001', N.line);
await salesReturn(X.invoice, 'r87ev-sales-return-key-x-0001', X.line);

const reserve = (orderId, key, invoiceHint) => refunds.request(reviewerA.id, C1, orderId, key, {
  amountMinor: 400, assetAccountId: ACC1, reason: 'استرداد رصيد العميل بموجب قرار موثق رقم ' + invoiceHint
});

const rP = reserve(P.order, 'r87ev-refund-key-posted-0001', 'P');
const rN = reserve(N.order, 'r87ev-refund-key-notsent-0001', 'N');
const rX = reserve(X.order, 'r87ev-refund-key-cross-0001', 'X');

const eventCount = () => db.prepare('SELECT count(*) n FROM customer_refund_events').get().n;
const auditRows = (entityId) => db.prepare("SELECT action FROM audit_log WHERE entity_id=? AND action LIKE 'refund.%' ORDER BY created_at,id").all(entityId).map(r => r.action);

after(() => app.close());

test('case 1 — posted event on a reserved refund: state settles, event row and refund.posted audit are written', () => {
  const before = eventCount();
  const res = refunds.event(reviewerB.id, C1, P.order, rP.id, 'r87ev-event-key-posted-0001', {
    kind: 'posted', note: 'تم تنفيذ الصرف يدويًا وتوثيق مرجع التحويل البنكي', evidenceReference: 'R87EV-PAYOUT-P-0001', confirmedExecuted: true
  });
  assert.equal(res.status, 'posted');
  assert.equal(res.requestId, rP.id);
  assert.equal(res.companyId, C1);
  assert.equal(res.providerTransferInitiated, false);
  assert.ok(res.journalId, 'a posted refund must reference its posted journal entry');
  assert.equal(eventCount(), before + 1, 'exactly one event row must be inserted');
  const ev = db.prepare('SELECT kind, evidence_reference, actor_id, journal_entry_id FROM customer_refund_events WHERE request_id=?').get(rP.id);
  assert.equal(ev.kind, 'posted');
  assert.equal(ev.evidence_reference, 'R87EV-PAYOUT-P-0001');
  assert.equal(ev.actor_id, reviewerB.id);
  assert.equal(ev.journal_entry_id, res.journalId);
  assert.deepEqual(auditRows(rP.id), ['refund.reserved', 'refund.posted'], 'audit trail must record reservation then posting');
  const je = db.prepare("SELECT status, source_type, source_id FROM journal_entries WHERE id=?").get(res.journalId);
  assert.equal(je.status, 'posted');
  assert.equal(je.source_type, 'customer_refund');
  assert.equal(je.source_id, rP.id);
});

test('case 2 — not_sent event settles the refund without a payout journal', () => {
  const before = eventCount();
  const res = refunds.event(reviewerB.id, C1, N.order, rN.id, 'r87ev-event-key-notsent-001', {
    kind: 'not_sent', note: 'تقرر عدم إرسال المبلغ وإبقاء الرصيد دائنًا للعميل'
  });
  assert.equal(res.status, 'not_sent');
  assert.equal(res.journalId, null);
  assert.equal(eventCount(), before + 1);
  const ev = db.prepare('SELECT kind, journal_entry_id FROM customer_refund_events WHERE request_id=?').get(rN.id);
  assert.equal(ev.kind, 'not_sent');
  assert.equal(ev.journal_entry_id, null);
  assert.deepEqual(auditRows(rN.id), ['refund.reserved', 'refund.not_sent']);
});

test('case 3 — an employee of another company cannot place an event on this refund: 404, no write, no audit row', () => {
  const before = eventCount();
  const beforeAudit = auditRows(rX.id);
  assert.throws(
    () => refunds.event(outsider.id, C2, O.order, rX.id, 'r87ev-event-key-cross-00001', {
      kind: 'posted', note: 'محاولة إثبات صرف على استرداد يخص شركة أخرى', evidenceReference: 'R87EV-PAYOUT-X-0001', confirmedExecuted: true
    }),
    (e) => { assert.equal(status(e), 404); assert.match(String(e.message), /not found/i); return true; }
  );
  assert.equal(eventCount(), before, 'a refused cross-company event must not insert an event row');
  assert.deepEqual(auditRows(rX.id), beforeAudit, 'a refused cross-company event must not write an audit row');
  assert.equal(db.prepare('SELECT count(*) n FROM customer_refund_events WHERE request_id=?').get(rX.id).n, 0);
});
