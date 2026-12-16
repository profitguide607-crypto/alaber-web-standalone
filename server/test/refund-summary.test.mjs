// Round 85 / LEGACY-R23-03 — P0 regression for the refund summary query.
// Background: summary() in customer-refunds.service.ts carried an unbalanced COALESCE and a
// trailing comma for five rounds (introduced by bdfa6a3, fixed in R84) because NO test ever
// called summary(). This test calls it against the real migrated schema and real services.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseService } from '../dist/database.service.js';
import { AccountingService } from '../dist/accounting/accounting.service.js';
import { CustomerRefundsService } from '../dist/accounting/customer-refunds.service.js';

const C = 'company-1';
// Constraint order matters and is taken from rounds/085/STATIC-ISOLATION-AUDIT.md + the DDL:
// orders.sales_invoice_id -> sales_invoices(id) and invoice_draft_validate -> orders(id) form a
// two-table cycle, so the order is inserted first with sales_invoice_id NULL, then the invoice,
// then the order is linked. closed_order_guard only watches status, so this link is allowed.
const build = () => {
  const db = new DatabaseService(':memory:').database;
  db.prepare("UPDATE companies SET functional_currency='YER' WHERE id=?").run(C);
  const user = (id) => {
    db.prepare('INSERT INTO users(id,email,password_hash,display_name,status) VALUES(?,?,?,?,?)')
      .run(id, id + '@r85.test', 'r85-probe-hash', 'R85 ' + id, 'active');
    db.prepare('INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES(?,?)').run(id, C);
    db.prepare('INSERT OR IGNORE INTO user_company_roles(user_id,company_id,role_id) VALUES(?,?,?)').run(id, C, 'role-admin');
    return id;
  };
  const owner = user('r85-owner'), staff = user('r85-staff');
  const customer = db.prepare('SELECT id FROM customers WHERE company_id=? AND user_id=?').get(C, owner)?.id ?? 'r85-customer';
  if (customer === 'r85-customer') {
    db.prepare("INSERT INTO customers(id,company_id,user_id,customer_type,display_name,receivable_account_id) VALUES(?,?,?,'cash',?,?)")
      .run(customer, C, owner, 'R85 Customer', C + ':1200');
  }
  db.prepare("INSERT INTO orders(id,company_id,user_id,order_number,address_snapshot,status,currency,subtotal_minor,total_minor,idempotency_key,warehouse_id,customer_id,source_type) VALUES('r85-order',?,?,'R85-ORDER','{}','delivered','YER',1000,1000,'r85-order-key',?,?,'manual_admin')")
    .run(C, owner, 'warehouse-company1-main', customer);
  db.prepare("INSERT INTO journal_entries(id,company_id,entry_number,currency,occurred_at,description,status) VALUES('r85-je',?,'JE-R85','YER','2026-11-24T00:00:00.000Z','قيد مردود موثق','draft')").run(C);
  db.prepare("INSERT INTO journal_lines(id,journal_entry_id,company_id,account_id,description,debit_minor,credit_minor) VALUES('r85-dl','r85-je',?,?,'مردودات',300,0)").run(C, C + ':4200');
  db.prepare("INSERT INTO journal_lines(id,journal_entry_id,company_id,account_id,description,debit_minor,credit_minor) VALUES('r85-cl','r85-je',?,?,'رصيد العميل',0,300)").run(C, C + ':2200');
  db.prepare("UPDATE journal_entries SET status='posted' WHERE id='r85-je'").run();
  db.prepare("INSERT INTO sales_invoices(id,company_id,warehouse_id,customer_id,order_id,invoice_number,currency,subtotal_minor,total_minor,paid_minor,status,discount_minor,gross_subtotal_minor,source_type,net_subtotal_minor,tax_total_minor,tax_policy_revision,tax_price_mode,settlement_method,tax_display_mode) VALUES('r85-invoice',?,?,?,?,'INV-R85','YER',1000,1000,1000,'issued',0,1000,'manual_admin',1000,0,0,'exclusive','cash','summary')")
    .run(C, 'warehouse-company1-main', customer, 'r85-order');
  db.prepare("UPDATE orders SET sales_invoice_id='r85-invoice' WHERE id='r85-order'").run();
  db.prepare("INSERT INTO sales_returns(id,company_id,warehouse_id,invoice_id,return_number,reason,amount_minor,cost_minor,customer_credit_minor,journal_entry_id,idempotency_key,request_hash) VALUES('r85-return',?,?,?,'SR-R85','مرتجع موثق',300,0,300,'r85-je','r85-return-key-0001','r85-hash')")
    .run(C, 'warehouse-company1-main', 'r85-invoice');
  return { db, owner, staff, customer };
};
const service = (db) => {
  const accounting = new AccountingService({ get database() { return db; } });
  return new CustomerRefundsService({ get database() { return db; } }, accounting);
};

test('refund summary executes and returns its documented shape (P0 regression)', () => {
  const { db, staff } = build();
  try {
    const summary = service(db).summary(staff, C, 'r85-order');
    // The query used to throw `near ")": syntax error` here; preparing it at all is the regression.
    assert.equal(summary.companyId, C);
    assert.equal(summary.orderId, 'r85-order');
    assert.equal(summary.invoiceId, 'r85-invoice');
    assert.equal(summary.currency, 'YER');
    assert.equal(summary.totalMinor, 1000);
    assert.equal(summary.paidMinor, 1000);
    assert.deepEqual(summary.requests, []);
    assert.deepEqual(summary.events, []);
    assert.equal(summary.balance.credit_created_minor, 300);
    assert.equal(summary.balance.available_minor, 300);
    assert.equal(summary.payoutMode, 'manual_evidence_recording_only');
    assert.equal(summary.providerTransferInitiated, false);
    assert.ok(summary.assetAccounts.some(a => a.id === C + ':1100'));
  } finally { db.close(); }
});

test('refund summary reports a reserved request with its status and link columns', () => {
  const { db, staff, customer } = build();
  try {
    db.prepare(`INSERT INTO customer_refund_requests
      (id,company_id,invoice_id,customer_id,currency,amount_minor,asset_account_id,reason,actor_id,request_hash)
      VALUES('r85-refund',?,?,?,'YER',100,?,'استرداد رصيد العميل بعد مرتجع موثق','r85-staff','r85-refund-hash')`)
      .run(C, 'r85-invoice', customer, C + ':1100');
    const summary = service(db).summary(staff, C, 'r85-order');
    assert.equal(summary.requests.length, 1);
    const [row] = summary.requests;
    assert.equal(row.id, 'r85-refund');
    assert.equal(row.amount_minor, 100);
    // Reserved (no terminal event yet) and unlinked (no return document attached).
    assert.equal(row.status, 'reserved');
    assert.equal(row.linked_return_id, null);
    assert.equal(summary.balance.reserved_minor, 100);
    assert.equal(summary.balance.available_minor, 200);
    // Cross-company denial stays on the same query path.
    db.prepare('INSERT INTO users(id,email,password_hash,display_name,status) VALUES(?,?,?,?,?)').run('r85-outsider', 'r85-outsider@r85.test', 'r85-probe-hash', 'R85 outsider', 'active');
    db.prepare('INSERT INTO user_company_access(user_id,company_id) VALUES(?,?)').run('r85-outsider', 'company-2');
    db.prepare('INSERT INTO user_company_roles(user_id,company_id,role_id) VALUES(?,?,?)').run('r85-outsider', 'company-2', 'role-admin');
    assert.throws(() => service(db).summary('r85-outsider', C, 'r85-order'), e => e.getStatus() === 403);
  } finally { db.close(); }
});
