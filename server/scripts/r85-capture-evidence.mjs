// Round 85 / LEGACY-R23-03 — capture the 7-step refund cycle through the real HTTP surface.
// Real Nest app, real JWT from /v1/auth/register, real roles, real migrated SQLite, no service stub.
// Pre-existing rows (order / receipt / invoice / line / product) are seeded directly because the
// subject of the proof is the return path's HTTP contract, not checkout pricing. Every mutation
// below (request, review, sales return, refund, projection) goes through the controller + guard.
import { writeFileSync, mkdirSync } from 'node:fs';
import { DatabaseService } from '../dist/database.service.js';
import { grantCompanyRole } from '../test/company-role-fixtures.mjs';
import { app, request } from '../test/api-http-fixture.mjs';

const OUT = new URL('../../docs/production-closure-master/rounds/085/evidence/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const C = 'company-1', W = 'warehouse-company1-main', ACC = C + ':1100';
const db = app.get(DatabaseService).database;
const save = (name, payload) => { writeFileSync(OUT + name, JSON.stringify(payload, null, 2) + '\n'); return name + ' → ' + JSON.stringify(payload).length + ' bytes'; };
const audit = (entityId) => db.prepare('SELECT id,actor_user_id,action,entity_type,entity_id,metadata_json,created_at FROM audit_log WHERE entity_id=? ORDER BY created_at,id').all(entityId);

const register = async (email, displayName) => {
  const res = await request('/auth/register', { method: 'POST', body: JSON.stringify({ email, displayName, password: 'secure-password-123' }) });
  if (res.response.status !== 201) throw new Error('register ' + email + ' → ' + res.response.status + ' ' + JSON.stringify(res.body));
  return { token: res.body.accessToken, id: db.prepare('SELECT id FROM users WHERE email=?').get(email).id };
};

db.prepare("UPDATE companies SET functional_currency='YER' WHERE id=?").run(C);
const scope = (suffix, ownerId) => {
  const order = 'r85e-order-' + suffix, invoice = 'r85e-invoice-' + suffix, line = 'r85e-line-' + suffix;
  db.prepare('INSERT INTO products(id,sku,slug,name_ar,status) VALUES(?,?,?,?,?)').run('r85e-prod-' + suffix, 'R85E-' + suffix, 'r85e-' + suffix, 'منتج اختبار R85', 'active');
  db.prepare("INSERT INTO product_variants(id,product_id,sku,name,item_kind) VALUES(?,?,?,?,'stock')").run('r85e-var-' + suffix, 'r85e-prod-' + suffix, 'R85E-V-' + suffix, 'R85 variant');
  let customer = db.prepare('SELECT id FROM customers WHERE company_id=? AND user_id=?').get(C, ownerId)?.id;
  if (!customer) {
    customer = 'r85e-cust-' + suffix;
    db.prepare("INSERT INTO customers(id,company_id,user_id,customer_type,display_name,receivable_account_id) VALUES(?,?,?,'cash',?,?)")
      .run(customer, C, ownerId, 'R85E Customer ' + suffix, C + ':1200');
  }
  db.prepare("INSERT INTO orders(id,company_id,user_id,order_number,address_snapshot,status,currency,subtotal_minor,total_minor,idempotency_key,warehouse_id,customer_id,source_type) VALUES(?,?,?,?,'{}','delivered','YER',1000,1000,?,?,?,'manual_admin')")
    .run(order, C, ownerId, 'R85E-' + suffix.toUpperCase(), 'r85e-key-' + suffix, W, customer);
  db.prepare("INSERT INTO journal_entries(id,company_id,entry_number,currency,occurred_at,description,status) VALUES(?,?,?,'YER','2026-11-24T00:00:00.000Z','قيد إصدار فاتورة R85','draft')").run('r85e-je-' + suffix, C, 'JE-R85E-' + suffix.toUpperCase());
  db.prepare("INSERT INTO journal_lines(id,journal_entry_id,company_id,account_id,description,debit_minor,credit_minor) VALUES(?,?,?,?,'قبض نقدي',1000,0)").run('r85e-dl-' + suffix, 'r85e-je-' + suffix, C, C + ':1100');
  db.prepare("INSERT INTO journal_lines(id,journal_entry_id,company_id,account_id,description,debit_minor,credit_minor) VALUES(?,?,?,?,'إيراد مبيعات',0,1000)").run('r85e-cl-' + suffix, 'r85e-je-' + suffix, C, C + ':4100');
  db.prepare('UPDATE journal_entries SET status=? WHERE id=?').run('posted', 'r85e-je-' + suffix);
  db.prepare("INSERT INTO sales_invoices(id,company_id,warehouse_id,customer_id,order_id,invoice_number,currency,subtotal_minor,total_minor,paid_minor,status,discount_minor,gross_subtotal_minor,source_type,net_subtotal_minor,tax_total_minor,tax_policy_revision,tax_price_mode,settlement_method,tax_display_mode,journal_entry_id) VALUES(?,?,?,?,?,?,'YER',1000,1000,1000,'draft',0,1000,'manual_admin',1000,0,0,'exclusive','cash','summary',?)")
    .run(invoice, C, W, customer, order, 'R85E-INV-' + suffix.toUpperCase(), 'r85e-je-' + suffix);
  db.prepare("INSERT INTO sales_invoice_lines(id,invoice_id,variant_id,sku_snapshot,description_snapshot,item_kind,quantity,unit_price_minor,line_total_minor,net_line_total_minor,tax_total_minor) VALUES(?,?,?,?,?,'stock',2,500,1000,1000,0)")
    .run(line, invoice, 'r85e-var-' + suffix, 'R85E-V-' + suffix, 'منتج اختبار R85');
  db.prepare("UPDATE sales_invoices SET status='issued' WHERE id=?").run(invoice);
  db.prepare("UPDATE orders SET sales_invoice_id=? WHERE id=?").run(invoice, order);
  db.prepare("INSERT INTO customer_order_receipts(order_id,company_id,mode,created_at) VALUES(?,?,'paid','2026-11-24T00:00:00.000Z')").run(order, C);
  return { order, invoice, line };
};

const notes = [];
try {
  const owner = await register('r85e-owner@example.test', 'R85E Owner');
  const staff = await register('r85e-staff@example.test', 'R85E Staff');
  grantCompanyRole(db, staff.id, 'role-admin', C);
  const a = scope('a', owner.id), b = scope('b', owner.id);
  const authOwner = { authorization: `Bearer ${owner.token}` }, authStaff = { authorization: `Bearer ${staff.token}` };

  // 1 — customer creates a return request for a delivered invoice (order A)
  const reqA = await request(`/orders/${a.order}/return-requests`, { method: 'POST', headers: authOwner, body: JSON.stringify({ reason: 'المنتج وصل تالفًا ويحتاج إرجاعًا موثقًا' }) });
  notes.push(save('01-request-created.json', { round: 85, step: 1, method: 'POST', path: `/v1/orders/${a.order}/return-requests`, actor: 'customer (JWT)', status: reqA.response.status, body: reqA.body, seeded: { order: a.order, invoice: a.invoice } }));

  // 2 — employee rejects it with a documented note (order A request)
  const revA = await request(`/companies/${C}/return-requests/${reqA.body.id}/review`, { method: 'POST', headers: authStaff, body: JSON.stringify({ state: 'rejected', note: 'المستند غير مكتمل؛ رُفض الطلب بعد مراجعة إدارية موثقة', expectedRevision: 0 }) });
  notes.push(save('02-review-rejected.json', { round: 85, step: 2, method: 'POST', path: `/v1/companies/${C}/return-requests/${reqA.body.id}/review`, actor: 'company employee (role-admin JWT)', status: revA.response.status, body: revA.body, audit_log: audit(reqA.body.id) }));

  // 3 — customer creates a second request on a different invoice (order B)
  const reqB = await request(`/orders/${b.order}/return-requests`, { method: 'POST', headers: authOwner, body: JSON.stringify({ reason: 'المنتج غير مطابق للوصف ويحتاج إرجاعًا موثقًا' }) });
  notes.push(save('03-request-second.json', { round: 85, step: 3, method: 'POST', path: `/v1/orders/${b.order}/return-requests`, actor: 'customer (JWT)', status: reqB.response.status, body: reqB.body, seeded: { order: b.order, invoice: b.invoice } }));

  // 4 — employee creates the authoritative sales return document on invoice B
  const ret = await request(`/companies/${C}/invoices/${b.invoice}/returns`, { method: 'POST',
    headers: { ...authStaff, 'idempotency-key': 'r85e-sales-return-key-0001' },
    body: JSON.stringify({ reason: 'مرتجع موثق بموجب طلب الإرجاع المعتمد', lines: [{ invoiceLineId: b.line, quantity: 1 }] }) });
  notes.push(save('04-sales-return-created.json', { round: 85, step: 4, method: 'POST', path: `/v1/companies/${C}/invoices/${b.invoice}/returns`, actor: 'company employee (role-admin JWT)', status: ret.response.status, body: ret.body, audit_log: audit(ret.body?.id ?? 'r85e-noret') }));

  // 5 — employee fulfils request B linking the posted return document
  const revB = await request(`/companies/${C}/return-requests/${reqB.body.id}/review`, { method: 'POST', headers: authStaff,
    body: JSON.stringify({ state: 'fulfilled', note: 'قُبل الطلب بعد ربطه بمستند المرتجع المعتمد', expectedRevision: 0, salesReturnId: ret.body.id }) });
  notes.push(save('05-review-fulfilled.json', { round: 85, step: 5, method: 'POST', path: `/v1/companies/${C}/return-requests/${reqB.body.id}/review`, actor: 'company employee (role-admin JWT)', status: revB.response.status, body: revB.body, audit_log: audit(reqB.body.id) }));

  // 6 — employee records a refund linked to the fulfilled return
  const refund = await request(`/companies/${C}/orders/${b.order}/aftercare/refunds`, { method: 'POST',
    headers: { ...authStaff, 'idempotency-key': 'r85e-refund-request-key-0001' },
    body: JSON.stringify({ amountMinor: 400, assetAccountId: ACC, reason: 'استرداد رصيد العميل بعد مرتجع معتمد وموثق', customerReturnRequestId: reqB.body.id }) });
  notes.push(save('06-refund-linked.json', { round: 85, step: 6, method: 'POST', path: `/v1/companies/${C}/orders/${b.order}/aftercare/refunds`, actor: 'company employee (role-admin JWT)', status: refund.response.status, body: refund.body, audit_log: audit(refund.body?.id ?? 'r85e-norefund') }));

  // 7 — the order projection exposes the return document number and the refund state
  const proj = await request(`/orders/${b.order}`, { headers: authOwner });
  notes.push(save('07-projection-shows-fields.json', { round: 85, step: 7, method: 'GET', path: `/v1/orders/${b.order}`, actor: 'customer owner (JWT)', status: proj.response.status,
    fields: { sales_return_number: proj.body.sales_return_number, refund_state: proj.body.refund_state, owner_account_id: proj.body.owner_account_id, customer_received_at: proj.body.customer_received_at },
    full_projection: Object.fromEntries(Object.entries(proj.body).filter(([k]) => ['sales_return_number', 'refund_state', 'owner_account_id', 'customer_received_at', 'customer_return_policy'].includes(k))),
    refund_summary: (await request(`/companies/${C}/orders/${b.order}/aftercare`, { headers: authStaff })).body }));

  console.log(notes.join('\n'));
  console.log('HTTP STATUSES: request1=' + reqA.response.status + ' reject=' + revA.response.status + ' request2=' + reqB.response.status + ' salesReturn=' + ret.response.status + ' fulfil=' + revB.response.status + ' refund=' + refund.response.status + ' projection=' + proj.response.status);
  console.log('PROJECTION FIELDS: ' + JSON.stringify({ sales_return_number: proj.body.sales_return_number, refund_state: proj.body.refund_state }));
  if ([reqA, revA, reqB, ret, revB, refund, proj].some(r => r.response.status >= 400)) {
    console.log('EVIDENCE INCOMPLETE — some step failed; failing bodies:');
    for (const [name, r] of [['01', reqA], ['02', revA], ['03', reqB], ['04', ret], ['05', revB], ['06', refund], ['07', proj]]) if (r.response.status >= 400) console.log(name + ' ' + r.response.status + ' ' + JSON.stringify(r.body));
  }
} catch (error) {
  console.log('EVIDENCE FAILED: ' + error.message);
  console.log(notes.join('\n'));
} finally { await app.close(); }
