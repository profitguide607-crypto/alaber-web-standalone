// Round 86 / LEGACY-R23-03 — closes the R79 refund↔return link at the SERVICE layer.
// Evidence basis: aftercare.controller.ts:28 is the only caller of CustomerRefundsService.request,
// and rounds/085/evidence/06-refund-linked.json (path .../aftercare/refunds, status 201,
// body.status='reserved') proves that path runs in product. So `request` is live, not dead code —
// decision (أ): prove it with a direct service test.
//
// Real Nest container + real migrated SQLite + real JWT + real role-admin grant.
// No service stub, no privilege elevation, no permission bypass.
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

// Direct seeding of pre-existing rows only (order / receipt / invoice / journal / line), the same
// proven pattern as rounds/085 capture script: the subject of this test is the refund service,
// not checkout pricing. Every refund, review and sales return below goes through HTTP/real service.
const scope = (suffix, company, ownerId) => {
  const w = db.prepare('SELECT id FROM warehouses WHERE company_id=? AND is_default=1').get(company).id;
  const order = 'r86-order-' + suffix, invoice = 'r86-invoice-' + suffix, line = 'r86-line-' + suffix;
  db.prepare('INSERT INTO products(id,sku,slug,name_ar,status) VALUES(?,?,?,?,?)')
    .run('r86-prod-' + suffix, 'R86-' + suffix, 'r86-' + suffix, 'منتج اختبار R86', 'active');
  db.prepare("INSERT INTO product_variants(id,product_id,sku,name,item_kind) VALUES(?,?,?,?,'stock')")
    .run('r86-var-' + suffix, 'r86-prod-' + suffix, 'R86-V-' + suffix, 'R86 variant');
  let customer = db.prepare('SELECT id FROM customers WHERE company_id=? AND user_id=?').get(company, ownerId)?.id;
  if (!customer) {
    customer = 'r86-cust-' + suffix;
    db.prepare("INSERT INTO customers(id,company_id,user_id,customer_type,display_name,receivable_account_id) VALUES(?,?,?,'cash',?,?)")
      .run(customer, company, ownerId, 'R86 Customer ' + suffix, acc(company, 'receivables'));
  }
  db.prepare("INSERT INTO orders(id,company_id,user_id,order_number,address_snapshot,status,currency,subtotal_minor,total_minor,idempotency_key,warehouse_id,customer_id,source_type) VALUES(?,?,?,?,'{}','delivered','YER',1000,1000,?,?,?,'manual_admin')")
    .run(order, company, ownerId, 'R86-' + suffix.toUpperCase(), 'r86-key-' + suffix, w, customer);
  db.prepare("INSERT INTO journal_entries(id,company_id,entry_number,currency,occurred_at,description,status) VALUES(?,?,?,'YER','2026-11-24T00:00:00.000Z','قيد إصدار فاتورة R86','draft')")
    .run('r86-je-' + suffix, company, 'JE-R86-' + suffix.toUpperCase());
  db.prepare("INSERT INTO journal_lines(id,journal_entry_id,company_id,account_id,description,debit_minor,credit_minor) VALUES(?,?,?,?,'قبض نقدي',1000,0)")
    .run('r86-dl-' + suffix, 'r86-je-' + suffix, company, acc(company, 'cash'));
  db.prepare("INSERT INTO journal_lines(id,journal_entry_id,company_id,account_id,description,debit_minor,credit_minor) VALUES(?,?,?,?,'إيراد مبيعات',0,1000)")
    .run('r86-cl-' + suffix, 'r86-je-' + suffix, company, acc(company, 'sales'));
  db.prepare('UPDATE journal_entries SET status=? WHERE id=?').run('posted', 'r86-je-' + suffix);
  db.prepare("INSERT INTO sales_invoices(id,company_id,warehouse_id,customer_id,order_id,invoice_number,currency,subtotal_minor,total_minor,paid_minor,status,discount_minor,gross_subtotal_minor,source_type,net_subtotal_minor,tax_total_minor,tax_policy_revision,tax_price_mode,settlement_method,tax_display_mode,journal_entry_id) VALUES(?,?,?,?,?,?,'YER',1000,1000,1000,'draft',0,1000,'manual_admin',1000,0,0,'exclusive','cash','summary',?)")
    .run(invoice, company, w, customer, order, 'R86-INV-' + suffix.toUpperCase(), 'r86-je-' + suffix);
  db.prepare("INSERT INTO sales_invoice_lines(id,invoice_id,variant_id,sku_snapshot,description_snapshot,item_kind,quantity,unit_price_minor,line_total_minor,net_line_total_minor,tax_total_minor) VALUES(?,?,?,?,?,'stock',2,500,1000,1000,0)")
    .run(line, invoice, 'r86-var-' + suffix, 'R86-V-' + suffix, 'منتج اختبار R86');
  db.prepare("UPDATE sales_invoices SET status='issued' WHERE id=?").run(invoice);
  db.prepare('UPDATE orders SET sales_invoice_id=? WHERE id=?').run(invoice, order);
  db.prepare("INSERT INTO customer_order_receipts(order_id,company_id,mode,created_at) VALUES(?,?,'paid','2026-11-24T00:00:00.000Z')").run(order, company);
  return { order, invoice, line };
};

const register = async (email, displayName) => {
  const res = await request('/auth/register', { method: 'POST', body: JSON.stringify({ email, displayName, password: 'secure-password-123' }) });
  if (res.response.status !== 201) throw new Error('register ' + email + ' → ' + res.response.status + ' ' + JSON.stringify(res.body));
  return { token: res.body.accessToken, id: db.prepare('SELECT id FROM users WHERE email=?').get(email).id };
};

const owner = await register('r86-svc-owner@example.test', 'R86 Owner');
const staff = await register('r86-svc-staff@example.test', 'R86 Staff');
grantCompanyRole(db, staff.id, 'role-admin', C1);
grantCompanyRole(db, staff.id, 'role-admin', C2);

// a = credit source for the unlinked (backward-compat) case
// b = valid sales_return_id case
// d = customer_return_request_id case (and its duplicate)
// e = credit source for the cross-company link rejection
// c = a sales return that belongs to the OTHER company
const A = scope('a', C1, owner.id), B = scope('b', C1, owner.id), D = scope('d', C1, owner.id), E = scope('e', C1, owner.id);
const O = scope('c', C2, owner.id);
const auth = { authorization: `Bearer ${staff.token}` };

const salesReturn = async (company, invoiceId, key, lineId) => {
  const res = await request(`/companies/${company}/invoices/${invoiceId}/returns`, {
    method: 'POST', headers: { ...auth, 'idempotency-key': key },
    body: JSON.stringify({ reason: 'مرتجع موثق بموجب طلب الإرجاع المعتمد', lines: [{ invoiceLineId: lineId, quantity: 1 }] })
  });
  if (res.response.status >= 400) throw new Error('sales return ' + invoiceId + ' → ' + res.response.status + ' ' + JSON.stringify(res.body));
  return res.body;
};

const srA = await salesReturn(C1, A.invoice, 'r86-sales-return-key-a-0001', A.line);
const srB = await salesReturn(C1, B.invoice, 'r86-sales-return-key-b-0001', B.line);
const srD = await salesReturn(C1, D.invoice, 'r86-sales-return-key-d-0001', D.line);
await salesReturn(C1, E.invoice, 'r86-sales-return-key-e-0001', E.line);
const srOther = await salesReturn(C2, O.invoice, 'r86-sales-return-key-c-0001', O.line);

// request D is fulfilled against its own sales return, which is what customer_return_request_id must point at
const ownerAuth = { authorization: `Bearer ${owner.token}` };
const reqD = await request(`/orders/${D.order}/return-requests`, { method: 'POST', headers: ownerAuth, body: JSON.stringify({ reason: 'المنتج غير مطابق ويحتاج إرجاعًا موثقًا' }) });
if (reqD.response.status !== 201) throw new Error('return request → ' + reqD.response.status + ' ' + JSON.stringify(reqD.body));
const revD = await request(`/companies/${C1}/return-requests/${reqD.body.id}/review`, {
  method: 'POST', headers: auth,
  body: JSON.stringify({ state: 'fulfilled', note: 'قُبل الطلب بعد ربطه بمستند المرتجع المعتمد', expectedRevision: 0, salesReturnId: srD.id })
});
if (revD.response.status >= 400) throw new Error('review fulfilled → ' + revD.response.status + ' ' + JSON.stringify(revD.body));

const ACC1 = acc(C1, 'cash');
const status = (e) => (typeof e?.getStatus === 'function' ? e.getStatus() : e?.status);

after(() => app.close());

test('case 1 — a refund with no return link still succeeds (backward compatibility)', () => {
  const res = refunds.request(staff.id, C1, A.order, 'r86-refund-key-case1-0001', {
    amountMinor: 400, assetAccountId: ACC1, reason: 'استرداد رصيد العميل دون ربط بمرتجع (توافق خلفي)'
  });
  assert.equal(res.status, 'reserved');
  assert.equal(res.companyId, C1);
  assert.equal(res.invoiceId, A.invoice);
  assert.equal(res.payoutInitiated, false);
});

test('case 2 — a refund linked to a valid sales_return_id succeeds', () => {
  const res = refunds.request(staff.id, C1, B.order, 'r86-refund-key-case2-0001', {
    amountMinor: 400, assetAccountId: ACC1, reason: 'استرداد رصيد العميل بعد مرتجع معتمد وموثق', salesReturnId: srB.id
  });
  assert.equal(res.status, 'reserved');
  const row = db.prepare('SELECT sales_return_id, customer_return_request_id FROM customer_refund_requests WHERE id=?').get(res.id);
  assert.equal(row.sales_return_id, srB.id);
  assert.equal(row.customer_return_request_id, null);
});

test('case 3 — a sales_return_id belonging to another company is refused (409)', () => {
  const before = db.prepare('SELECT count(*) n FROM customer_refund_requests').get().n;
  assert.throws(
    () => refunds.request(staff.id, C1, E.order, 'r86-refund-key-case3-0001', {
      amountMinor: 400, assetAccountId: ACC1, reason: 'محاولة ربط استرداد شركة أ بمرتجع شركة ب', salesReturnId: srOther.id
    }),
    (e) => { assert.equal(status(e), 409); assert.match(String(e.message), /not in this invoice/); return true; }
  );
  assert.equal(db.prepare('SELECT count(*) n FROM customer_refund_requests').get().n, before, 'a refused link must not write a refund row');
});

test('case 4 — a duplicate refund on the same customer_return_request_id is refused (409)', () => {
  const first = refunds.request(staff.id, C1, D.order, 'r86-refund-key-case4a-0001', {
    amountMinor: 150, assetAccountId: ACC1, reason: 'استرداد أول مرتبط بطلب الإرجاع الموفَّى', customerReturnRequestId: reqD.body.id
  });
  assert.equal(first.status, 'reserved');
  const before = db.prepare('SELECT count(*) n FROM customer_refund_requests').get().n;
  assert.throws(
    () => refunds.request(staff.id, C1, D.order, 'r86-refund-key-case4b-0001', {
      amountMinor: 150, assetAccountId: ACC1, reason: 'استرداد ثانٍ لنفس طلب الإرجاع يجب رفضه', customerReturnRequestId: reqD.body.id
    }),
    (e) => { assert.equal(status(e), 409); return true; }
  );
  assert.equal(db.prepare('SELECT count(*) n FROM customer_refund_requests').get().n, before, 'the duplicate must not write a second row');
});
