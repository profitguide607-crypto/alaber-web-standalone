import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseService } from '../dist/database.service.js';
import ownership from '../dist/commerce/guest-account-link.js';
import receipts from '../dist/commerce/customer-receipt.service.js';
import returns from '../dist/commerce/customer-return.service.js';

// Authorization metadata only: no product/order/payment/invoice/journal rows.
// The order-shaped scope below is an input to a pure authorization adapter,
// not an inserted order or a substitute business-cycle acceptance test.
function fixture() {
  const service = new DatabaseService(':memory:'), db = service.database;
  for (const id of ['owner-account', 'other-account']) {
    db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES(?,?,?,'Ownership metadata','active')")
      .run(id, id + '@example.invalid', 'public-non-login-preservation-vector');
  }
  const token = randomBytes(32).toString('base64url');
  db.prepare(`INSERT INTO guest_sessions(id,token_hash,company_id,warehouse_id,expires_at)
    VALUES('existing-guest',?,'company-1','warehouse-company1-main','2099-01-01T00:00:00.000Z')`)
    .run(createHash('sha256').update(token).digest('hex'));
  const orderScope = {user_id: 'historic-user-not-rewritten', guest_session_id: 'existing-guest',
    company_id: 'company-1', warehouse_id: 'warehouse-company1-main'};
  const link = () => db.prepare(`INSERT INTO guest_account_links(guest_session_id,user_id,company_id,warehouse_id,operation_id,request_hash,response_json)
    VALUES('existing-guest','owner-account','company-1','warehouse-company1-main','metadata-operation-1',?,'{}')`).run('a'.repeat(64));
  return {service, db, token, orderScope, link};
}

test('all guest-token adapters reject the consumed bearer, even with linking disabled later', () => {
  const {service, db, token, orderScope, link} = fixture();
  const previous = process.env.ALABER_GUEST_ACCOUNT_LINKS_ENABLED;
  try {
    const r = new returns.CustomerReturnService(service, {});
    assert.equal(ownership.activeUnlinkedGuest(db, token).id, 'existing-guest');
    assert.equal(r.guest(token, orderScope).key, 'guest:existing-guest');
    link(); process.env.ALABER_GUEST_ACCOUNT_LINKS_ENABLED = 'false';
    assert.equal(ownership.activeUnlinkedGuest(db, token), null);
    assert.throws(() => r.guest(token, orderScope), e => e.getStatus() === 404);
    // Tripwire proves the actual receipt entry rejects a consumed token BEFORE
    // accessing orders or entering the unchanged financial confirmation path.
    let orderOrFinancialReads = 0;
    const guarded = {database: {prepare(sql) {
      if (/\b(?:orders|sales_invoices|customer_order_receipts)\b/.test(sql)) {
        orderOrFinancialReads++; throw new Error('financial_path_must_not_run');
      }
      return db.prepare(sql);
    }}};
    const receipt = new receipts.CustomerReceiptService(guarded, {});
    assert.throws(() => receipt.confirmGuest(token, 'not-a-created-order', {mode: 'paid'}), e => e.getStatus() === 404);
    assert.equal(orderOrFinancialReads, 0);
    assert.equal(ownership.activeUnlinkedGuest(db, ''), null);
    assert.equal(ownership.activeUnlinkedGuest(db, 'a'.repeat(129)), null);
  } finally {
    if (previous === undefined) delete process.env.ALABER_GUEST_ACCOUNT_LINKS_ENABLED; else process.env.ALABER_GUEST_ACCOUNT_LINKS_ENABLED = previous;
    service.onModuleDestroy();
  }
});

test('linked account continues the original guest request principal without changing any historical identity', () => {
  const {service, db, token, orderScope, link} = fixture();
  try {
    const users = db.prepare('SELECT * FROM users ORDER BY id').all();
    assert.equal(ownership.orderOwnershipPrincipal(db, 'owner-account', orderScope), null);
    link();
    const expected = {user: null, guest: 'existing-guest', key: 'guest:existing-guest', actor: 'owner-account'};
    assert.deepEqual(ownership.orderOwnershipPrincipal(db, 'owner-account', orderScope), expected);
    const r = new returns.CustomerReturnService(service, {});
    assert.deepEqual(r.user('owner-account', orderScope), expected);
    assert.equal(ownership.orderOwnershipPrincipal(db, 'other-account', orderScope), null);
    for (const changed of [{...orderScope, company_id: 'company-2'}, {...orderScope, warehouse_id: 'warehouse-company2-main'},
      {...orderScope, guest_session_id: 'different-guest'}, {...orderScope, guest_session_id: null}]) {
      assert.equal(ownership.orderOwnershipPrincipal(db, 'owner-account', changed), null);
    }
    db.prepare("UPDATE guest_sessions SET expires_at='2000-01-01T00:00:00.000Z'").run();
    assert.deepEqual(ownership.orderOwnershipPrincipal(db, 'owner-account', orderScope), expected);
    assert.equal(ownership.activeUnlinkedGuest(db, token), null);
    assert.deepEqual(db.prepare('SELECT * FROM users ORDER BY id').all(), users);
    for (const table of ['products', 'orders', 'sales_invoices', 'journal_entries', 'customer_return_requests', 'customer_order_receipts']) {
      assert.equal(db.prepare(`SELECT count(*) n FROM ${table}`).get().n, 0);
    }
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { service.onModuleDestroy(); }
});

// A deterministic concurrency boundary, not an order fixture: only authorization
// SELECTs get a scope-shaped result. Any business lookup is a tripwire failure.
function transactionTripwire(f) {
  const observed = {financialReads: 0, began: 0, rolledBack: 0};
  return {observed, store: {database: {
    prepare(sql) {
      if (sql.startsWith('SELECT user_id,company_id,warehouse_id,guest_session_id FROM orders') ||
          sql.startsWith('SELECT id,company_id,user_id,guest_session_id,warehouse_id,status FROM orders')) {
        return {get: () => ({...f.orderScope, id: 'scope-input-only', status: 'shipped'})};
      }
      if (sql.startsWith('SELECT 1 FROM orders WHERE id=')) return {get: () => ({present: 1})};
      if (/\b(?:sales_invoices|customer_order_receipts|customer_return_requests)\b/.test(sql)) {
        observed.financialReads++; throw new Error('business_path_must_not_run');
      }
      return f.db.prepare(sql);
    },
    exec(sql) {
      if (sql === 'BEGIN IMMEDIATE') { f.link(); observed.began++; }
      if (sql === 'ROLLBACK') observed.rolledBack++;
      return f.db.exec(sql);
    },
  }}};
}

test('receipt rejects a guest proof consumed between initial check and transaction lock', () => {
  const f = fixture();
  try {
    const guarded = transactionTripwire(f);
    const receipt = new receipts.CustomerReceiptService(guarded.store, {});
    assert.throws(() => receipt.confirmGuest(f.token, 'scope-input-only', {mode: 'paid'}), e => e.getStatus() === 404);
    assert.deepEqual(guarded.observed, {financialReads: 0, began: 1, rolledBack: 1});
    assert.equal(f.db.prepare('SELECT count(*) n FROM customer_order_receipts').get().n, 0);
  } finally { f.service.onModuleDestroy(); }
});

test('return request rejects a guest proof consumed between initial check and transaction lock', () => {
  const f = fixture();
  try {
    const guarded = transactionTripwire(f);
    const r = new returns.CustomerReturnService(guarded.store, {});
    assert.throws(() => r.submitGuest(f.token, 'scope-input-only', 'Ownership metadata test'), e => e.getStatus() === 404);
    assert.deepEqual(guarded.observed, {financialReads: 0, began: 1, rolledBack: 1});
    assert.equal(f.db.prepare('SELECT count(*) n FROM customer_return_requests').get().n, 0);
  } finally { f.service.onModuleDestroy(); }
});

test('original account ownership remains unchanged and suspended principals never inherit linked access', () => {
  const {service, db, orderScope, link} = fixture();
  try {
    link();
    const original = {...orderScope, user_id: 'other-account', guest_session_id: null};
    assert.deepEqual(ownership.orderOwnershipPrincipal(db, 'other-account', original),
      {user: 'other-account', guest: null, key: 'user:other-account', actor: 'other-account'});
    db.prepare("UPDATE users SET status='suspended' WHERE id='owner-account'").run();
    assert.equal(ownership.orderOwnershipPrincipal(db, 'owner-account', orderScope), null);
    db.prepare("UPDATE users SET status='suspended' WHERE id='other-account'").run();
    assert.equal(ownership.orderOwnershipPrincipal(db, 'other-account', original), null);
  } finally { service.onModuleDestroy(); }
});
