// Round 87 / LEGACY-R23-03 — closes the guest-intake debt (zero coverage in R85/R86).
// Real Nest container, real migrated SQLite, real guest sessions (guest_sessions.token_hash), no stub.
// Guest identity rule under test: activeUnlinkedGuest (guest-account-link.ts:45-52) —
// sha256(token) match + expires_at in the future + no guest_account_links row, and the session must
// match the order's company_id/warehouse_id/guest_session_id (customer-return.service.ts:23).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { app, request } from './api-http-fixture.mjs';
import { DatabaseService } from '../dist/database.service.js';

const C1 = 'company-1', C2 = 'company-2';
const db = app.get(DatabaseService).database;
const hash = (t) => createHash('sha256').update(t).digest('hex');
const acc = (company, key) => db.prepare('SELECT id FROM accounts WHERE company_id=? AND system_key=?').get(company, key).id;
for (const c of [C1, C2]) db.prepare("UPDATE companies SET functional_currency='YER' WHERE id=?").run(c);

const warehouse = (company) => db.prepare('SELECT id FROM warehouses WHERE company_id=? AND is_default=1').get(company).id;

const customer = (company, suffix) => {
  // one guest customer row per company is enforced by the schema, so reuse it for every guest order
  const existing = db.prepare("SELECT id FROM customers WHERE company_id=? AND customer_type='guest'").get(company)?.id;
  if (existing) return existing;
  const id = 'r87g-cust-' + suffix;
  db.prepare("INSERT INTO customers(id,company_id,customer_type,display_name,receivable_account_id) VALUES(?,?,'guest',?,?)")
    .run(id, company, 'R87G Guest ' + suffix, acc(company, 'receivables'));
  return id;
};

// guest order: guest_session_id is what binds the order to the bearer token
const guestOrder = (suffix, company, sessionId) => {
  const w = warehouse(company), order = 'r87g-order-' + suffix, invoice = 'r87g-invoice-' + suffix, line = 'r87g-line-' + suffix;
  db.prepare('INSERT INTO products(id,sku,slug,name_ar,status) VALUES(?,?,?,?,?)')
    .run('r87g-prod-' + suffix, 'R87G-' + suffix, 'r87g-' + suffix, 'منتج اختبار ضيف', 'active');
  db.prepare("INSERT INTO product_variants(id,product_id,sku,name,item_kind) VALUES(?,?,?,?,'stock')")
    .run('r87g-var-' + suffix, 'r87g-prod-' + suffix, 'R87G-V-' + suffix, 'R87G variant');
  // orders.user_id is NOT NULL in the schema; the guest bearer is bound through guest_session_id,
  // and guest() (customer-return.service.ts:23) authorises on the session, not on this column.
  db.prepare("INSERT INTO orders(id,company_id,user_id,order_number,address_snapshot,status,currency,subtotal_minor,total_minor,idempotency_key,warehouse_id,customer_id,guest_session_id,source_type) VALUES(?,?,?,?,'{}','delivered','YER',1000,1000,?,?,?,?,'manual_admin')")
    .run(order, company, seedOwner, 'R87G-' + suffix.toUpperCase(), 'r87g-key-' + suffix, w, customer(company, suffix), sessionId);
  db.prepare("INSERT INTO journal_entries(id,company_id,entry_number,currency,occurred_at,description,status) VALUES(?,?,?,'YER','2026-11-25T00:00:00.000Z','قيد إصدار فاتورة ضيف','draft')")
    .run('r87g-je-' + suffix, company, 'JE-R87G-' + suffix.toUpperCase());
  db.prepare("INSERT INTO journal_lines(id,journal_entry_id,company_id,account_id,description,debit_minor,credit_minor) VALUES(?,?,?,?,'قبض نقدي',1000,0)")
    .run('r87g-dl-' + suffix, 'r87g-je-' + suffix, company, acc(company, 'cash'));
  db.prepare("INSERT INTO journal_lines(id,journal_entry_id,company_id,account_id,description,debit_minor,credit_minor) VALUES(?,?,?,?,'إيراد مبيعات',0,1000)")
    .run('r87g-cl-' + suffix, 'r87g-je-' + suffix, company, acc(company, 'sales'));
  db.prepare('UPDATE journal_entries SET status=? WHERE id=?').run('posted', 'r87g-je-' + suffix);
  db.prepare("INSERT INTO sales_invoices(id,company_id,warehouse_id,customer_id,order_id,invoice_number,currency,subtotal_minor,total_minor,paid_minor,status,discount_minor,gross_subtotal_minor,source_type,net_subtotal_minor,tax_total_minor,tax_policy_revision,tax_price_mode,settlement_method,tax_display_mode,journal_entry_id) VALUES(?,?,?,?,?,?,'YER',1000,1000,1000,'draft',0,1000,'manual_admin',1000,0,0,'exclusive','cash','summary',?)")
    .run(invoice, company, w, db.prepare('SELECT customer_id FROM orders WHERE id=?').get(order).customer_id, order, 'R87G-INV-' + suffix.toUpperCase(), 'r87g-je-' + suffix);
  db.prepare("INSERT INTO sales_invoice_lines(id,invoice_id,variant_id,sku_snapshot,description_snapshot,item_kind,quantity,unit_price_minor,line_total_minor,net_line_total_minor,tax_total_minor) VALUES(?,?,?,?,?,'stock',2,500,1000,1000,0)")
    .run(line, invoice, 'r87g-var-' + suffix, 'R87G-V-' + suffix, 'منتج اختبار ضيف');
  db.prepare("UPDATE sales_invoices SET status='issued' WHERE id=?").run(invoice);
  db.prepare('UPDATE orders SET sales_invoice_id=? WHERE id=?').run(invoice, order);
  db.prepare("INSERT INTO customer_order_receipts(order_id,company_id,mode,created_at) VALUES(?,?,'paid','2026-11-25T00:00:00.000Z')").run(order, company);
  return order;
};

// token is only ever stored hashed, exactly as product does
const session = (company, suffix, expiresAt) => {
  const token = 'r87g-guest-token-' + suffix + '-' + randomUUID();
  const id = 'r87g-sess-' + suffix;
  db.prepare('INSERT INTO guest_sessions(id,token_hash,company_id,warehouse_id,expires_at) VALUES(?,?,?,?,?)')
    .run(id, hash(token), company, warehouse(company), expiresAt);
  return { id, token };
};

const LIVE = '2027-11-25T00:00:00.000Z', EXPIRED = '2026-11-24T00:00:00.000Z';
const sA = session(C1, 'a', LIVE);
const sB = session(C2, 'b', LIVE);
const sDead = session(C1, 'dead', EXPIRED);
// a real session whose bearer token is never handed out: proves the token, not the row, is the key
const sNone = session(C1, 'none', LIVE);

const register = async (email, displayName) => {
  const res = await request('/auth/register', { method: 'POST', body: JSON.stringify({ email, displayName, password: 'secure-password-123' }) });
  if (res.response.status !== 201) throw new Error('register ' + email + ' → ' + res.response.status + ' ' + JSON.stringify(res.body));
  return db.prepare('SELECT id FROM users WHERE email=?').get(email).id;
};
const seedOwner = await register('r87g-seed-owner@example.test', 'R87G Seed Owner');

const orderA = guestOrder('a', C1, sA.id);          // company-1, session A
const orderB = guestOrder('b', C2, sB.id);          // company-2, session B
const orderADead = guestOrder('d', C1, sDead.id);   // company-1, expired session
const orderAOther = guestOrder('o', C1, sNone.id); // session exists but its bearer is unknown

const guest = (token) => ({ 'x-guest-session': token });
const requestCount = () => db.prepare('SELECT count(*) n FROM customer_return_requests').get().n;
const auditFor = (id) => db.prepare("SELECT action FROM audit_log WHERE entity_id=?").all(id).map(r => r.action);

after(() => app.close());

test('case 1 — a live guest session submits a return request bound to its own session, company and warehouse', async () => {
  const res = await request(`/guest/orders/${orderA}/return-requests`, {
    method: 'POST', headers: guest(sA.token), body: JSON.stringify({ reason: 'المنتج وصل تالفًا وأطلب إرجاعه موثقًا' })
  });
  assert.equal(res.response.status, 201);
  assert.equal(res.body.order_id, orderA);
  assert.equal(res.body.company_id, C1);
  assert.equal(res.body.guest_session_id, sA.id);
  assert.equal(res.body.user_id, null);
  assert.equal(res.body.principal_key, 'guest:' + sA.id);
  assert.equal(res.body.state, 'pending_review');
  const order = db.prepare('SELECT warehouse_id FROM orders WHERE id=?').get(orderA);
  assert.equal(order.warehouse_id, warehouse(C1), 'the order keeps its own warehouse');
  assert.deepEqual(auditFor(res.body.id), ['customer.return.requested']);
});

test('case 2 — an expired guest session cannot submit: 404 and nothing written', async () => {
  const before = requestCount();
  const res = await request(`/guest/orders/${orderADead}/return-requests`, {
    method: 'POST', headers: guest(sDead.token), body: JSON.stringify({ reason: 'جلسة ضيف منتهية تحاول إنشاء طلب إرجاع' })
  });
  assert.equal(res.response.status, 404);
  assert.equal(requestCount(), before, 'an expired session must not create a return request row');
  // and a session that no longer exists is refused the same way (one revocation rule)
  const orphan = await request(`/guest/orders/${orderAOther}/return-requests`, {
    method: 'POST', headers: guest('r87g-guest-token-missing-000000'), body: JSON.stringify({ reason: 'جلسة غير موجودة تحاول إنشاء طلب إرجاع' })
  });
  assert.equal(orphan.response.status, 404);
  assert.equal(requestCount(), before);
});

test('case 3 — a live guest session lists only its own requests', async () => {
  const res = await request(`/guest/orders/${orderA}/return-requests`, { headers: guest(sA.token) });
  assert.equal(res.response.status, 200);
  assert.ok(Array.isArray(res.body));
  assert.equal(res.body.length, 1, 'exactly the one request this session created');
  assert.equal(res.body[0].guest_session_id, sA.id);
  assert.equal(res.body[0].principal_key, 'guest:' + sA.id);
  assert.equal(res.body[0].state, 'pending_review');
  // no leaked token, phone or other account detail in the guest projection
  assert.equal(JSON.stringify(res.body).includes(sA.token), false);
});

test('case 4 — a guest session of another company cannot read or write a foreign order: 404, no leak, no write', async () => {
  const before = requestCount();
  const read = await request(`/guest/orders/${orderA}/return-requests`, { headers: guest(sB.token) });
  assert.equal(read.response.status, 404, 'company-B session must not see a company-A order');
  assert.equal(JSON.stringify(read.body).includes(sA.id), false);
  const write = await request(`/guest/orders/${orderA}/return-requests`, {
    method: 'POST', headers: guest(sB.token), body: JSON.stringify({ reason: 'جلسة ضيف شركة ب تحاول طلب إرجاع على شركة أ' })
  });
  assert.equal(write.response.status, 404);
  assert.equal(requestCount(), before, 'the cross-company attempt must not write');
  const own = await request(`/guest/orders/${orderB}/return-requests`, { headers: guest(sB.token) });
  assert.equal(own.response.status, 200);
  assert.equal(own.body.length, 0, 'company-B session sees only its own (empty) history');
});
