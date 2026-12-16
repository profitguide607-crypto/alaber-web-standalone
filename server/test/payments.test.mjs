import { DeliveryCategoriesService } from '../dist/shipping/delivery-categories.service.js';
import { reviewedFixtureCheckout } from './reviewed-checkout-fixture.mjs';
import { createFixtureAddress } from './canonical-address-fixture.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { grantCompanyRole } from './company-role-fixtures.mjs';
import { DatabaseService } from '../dist/database.service.js';
import { AccountingService } from '../dist/accounting/accounting.service.js';
import { BankAccountsService } from '../dist/accounting/bank-accounts.service.js';
import { InventoryService } from '../dist/accounting/inventory.service.js';
import { SalesService } from '../dist/accounting/sales.service.js';
import { CommerceService } from '../dist/commerce/commerce.service.js';
import { MarketplaceOfferService } from '../dist/marketplace/marketplace-offer.service.js';
import { MarketplaceCommissionService } from '../dist/marketplace/marketplace-commission.service.js';
import { PaymentsService } from '../dist/payments/payments.service.js';
import { PaymentIntentsService } from '../dist/payments/payment-intents.service.js';

const stores = [];
function fixture() {
  const store = new DatabaseService(':memory:'); stores.push(store);
  const db = store.database, company = 'company-1';
  db.prepare("UPDATE companies SET functional_currency='JOD' WHERE id=?").run(company);
  for (const [id, role] of [['buyer', 'role-customer'], ['buyer2', 'role-customer'], ['admin', 'role-admin'], ['reviewer', 'role-accountant']]) {
    db.prepare('INSERT INTO users(id,email,password_hash,display_name,status) VALUES(?,?,\'hash\',?,\'active\')').run(id, `${id}@test.invalid`, id);
    grantCompanyRole(db, id, role, company);
  }
  grantCompanyRole(db, 'buyer', 'role-accountant', company);
  db.exec(`INSERT INTO categories(id,slug,name_ar) VALUES('pay-cat','payments','منتجات الدفع');
    INSERT INTO price_lists(id,code,name,currency,is_default) VALUES('pay-list','pay-default','Payment Test','JOD',1);
    INSERT INTO products(id,category_id,sku,slug,name_ar,status) VALUES('pay-product','pay-cat','PAY-TEST','payment-test','اختبار','active');
    INSERT INTO product_variants(id,product_id,sku,name) VALUES('pay-variant','pay-product','PAY-TEST-1','واحد');
    INSERT INTO product_prices(price_list_id,variant_id,amount_minor) VALUES('pay-list','pay-variant',1250);`);
  const accounting = new AccountingService(store);
  new InventoryService(store, accounting).receive('admin', company, 'warehouse-company1-main', {
    type: 'opening', reference: 'in-memory payment test inventory', idempotencyKey: 'payment-stock-opening-000001',
    lines: [{ variantId: 'pay-variant', quantity: 10, unitCostMinor: 300 }],
  });
  const sales = new SalesService(store, accounting);
  const commerce = new CommerceService(store, sales, new MarketplaceOfferService(store, accounting), new MarketplaceCommissionService(store, accounting), new DeliveryCategoriesService(store, accounting), accounting);
  const bank = new BankAccountsService(store, accounting).create('admin', company, {
    code: 'PAYTEST1', nameAr: 'اختبار مصرف', nameEn: 'Test Bank', bankName: 'Test Bank', accountLast4: '4821',
  });
  const payments = new PaymentsService(store, accounting);
  const method = payments.createMethod('admin', company, {
    transferType: 'bank_transfer', publicLabel: 'تحويل مصرفي', publicInstructions: 'أدخل مرجع التحويل هنا', currency: 'JOD', bankAccountId: bank.id,
  });
  return { store, db, company, accounting, commerce, payments, bank, method };
}
function checkout(f, userId, key) {
  const address = createFixtureAddress(f.commerce, userId, { recipient: 'Buyer', phone: '+962700000000', countryCode: 'JO', city: 'Amman', addressLine: 'Test address' });
  f.commerce.setCartItem(userId, 'pay-variant', 1, f.company, 'warehouse-company1-main');
  return reviewedFixtureCheckout(f.commerce, userId, address.id, key, f.company, 'warehouse-company1-main');
}
afterEach(() => { while (stores.length) stores.pop().onModuleDestroy(); });

test('retention unset is explicit, blocks method activation and proof submission', () => {
  const f = fixture();
  assert.deepEqual(f.payments.publicMethods('buyer', f.company), { companyId: f.company, retentionConfigured: false, retentionDays: null, methods: [] });
  assert.throws(() => f.payments.setMethodStatus('admin', f.company, f.method.id, true), { status: 409 });
  assert.throws(() => f.payments.submitProof('buyer', f.company, 'unknown-invoice', f.method.id, 'some reference'), /retention/i);
  assert.equal(f.db.prepare('SELECT is_active FROM customer_payment_methods WHERE id=?').get(f.method.id).is_active, 0);
});

test('proof submission is tenant- and owner-scoped, matches invoice currency and outstanding amount, and allows one pending proof', () => {
  const f = fixture();
  f.payments.retention('admin', f.company, 30);
  f.payments.setMethodStatus('admin', f.company, f.method.id, true);
  const owned = checkout(f, 'buyer', 'payment-order-owned-0001');
  const other = checkout(f, 'buyer2', 'payment-order-other-0001');
  f.accounting.recordReceipt('reviewer', f.company, { invoiceId: owned.sales_invoice_id, amountMinor: 250, method: 'cash', idempotencyKey: 'partial-receipt-0001' });
  assert.throws(() => f.payments.submitProof('buyer', f.company, other.sales_invoice_id, f.method.id, 'not-owned'), { status: 404 });
  assert.throws(() => f.payments.submitProof('buyer', 'company-2', owned.sales_invoice_id, f.method.id, 'cross-company'), { status: 404 });
  const proof = f.payments.submitProof('buyer', f.company, owned.sales_invoice_id, f.method.id, 'bank-reference-001');
  assert.equal(proof.amountMinor, owned.total_minor - 250);
  assert.equal(proof.currency, 'JOD');
  assert.equal(f.db.prepare('SELECT paid_minor FROM sales_invoices WHERE id=?').get(owned.sales_invoice_id).paid_minor, 250);
  assert.throws(() => f.payments.submitProof('buyer', f.company, owned.sales_invoice_id, f.method.id, 'bank-reference-002'), { status: 409 });
  assert.throws(() => f.payments.listProofs('reviewer', 'company-2'), { status: 403 });
});

test('customer proof history exposes only the authenticated customer’s owned invoice', () => {
  const f = fixture();
  f.payments.retention('admin', f.company, 30);
  f.payments.setMethodStatus('admin', f.company, f.method.id, true);
  const order = checkout(f, 'buyer', 'payment-order-mine-001');
  const proof = f.payments.submitProof('buyer', f.company, order.sales_invoice_id, f.method.id, 'customer-history-ref');
  const own = f.payments.customerProofs('buyer', f.company, order.sales_invoice_id);
  assert.equal(own.length, 1);
  assert.equal(own[0].id, proof.id);
  assert.equal(own[0].status, 'pending');
  assert.deepEqual(f.payments.customerProofs('buyer2', f.company, order.sales_invoice_id), []);
  assert.throws(() => f.payments.customerProofs('reviewer', f.company, order.sales_invoice_id), { status: 404 });
});

test('rejection requires a reason, self-review is forbidden, and rejected proof cannot post a receipt', () => {
  const f = fixture();
  f.payments.retention('admin', f.company, 7);
  f.payments.setMethodStatus('admin', f.company, f.method.id, true);
  const order = checkout(f, 'buyer', 'payment-order-reject-001');
  const proof = f.payments.submitProof('buyer', f.company, order.sales_invoice_id, f.method.id, 'bank-reference-reject');
  assert.throws(() => f.payments.review('buyer', f.company, proof.id, { decision: 'accepted' }), { status: 403 });
  assert.throws(() => f.payments.review('reviewer', f.company, proof.id, { decision: 'rejected' }), { status: 400 });
  assert.throws(() => f.payments.review('reviewer', f.company, proof.id, { decision: 'accepted' }), /statement verification/);
  assert.equal(f.payments.review('reviewer', f.company, proof.id, { decision: 'rejected', reason: 'Reference not verified' }).status, 'rejected');
  assert.throws(() => f.payments.review('reviewer', f.company, proof.id, { decision: 'accepted', verifiedReceived: true, receivedReference: 'QA-statement-reference' }), { status: 409 });
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM payment_receipts WHERE invoice_id=?').get(order.sales_invoice_id).n, 0);
});

test('acceptance posts one linked receipt atomically and retry returns the same immutable receipt', () => {
  const f = fixture();
  f.payments.retention('admin', f.company, 14);
  f.payments.setMethodStatus('admin', f.company, f.method.id, true);
  const order = checkout(f, 'buyer', 'payment-order-accept-001');
  const proof = f.payments.submitProof('buyer', f.company, order.sales_invoice_id, f.method.id, 'bank-reference-accept');
  const receipt = f.payments.review('reviewer', f.company, proof.id, { decision: 'accepted', verifiedReceived: true, receivedReference: 'QA-statement-reference' });
  const retry = f.payments.review('reviewer', f.company, proof.id, { decision: 'accepted', verifiedReceived: true, receivedReference: 'QA-statement-reference' });
  assert.equal(retry.id, receipt.id);
  assert.equal(f.db.prepare('SELECT review_reason FROM customer_payment_proofs WHERE id=?').get(proof.id).review_reason, 'Receiving statement: QA-statement-reference');
  assert.throws(() => f.db.prepare("UPDATE customer_payment_proofs SET review_reason='changed' WHERE id=?").run(proof.id), /review is immutable/);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM payment_receipts WHERE invoice_id=?').get(order.sales_invoice_id).n, 1);
  assert.deepEqual({ status: f.db.prepare('SELECT status FROM customer_payment_proofs WHERE id=?').get(proof.id).status,
    receiptId: f.db.prepare('SELECT receipt_id FROM customer_payment_proofs WHERE id=?').get(proof.id).receipt_id }, { status: 'accepted', receiptId: receipt.id });
  assert.equal(f.db.prepare('SELECT status FROM sales_invoices WHERE id=?').get(order.sales_invoice_id).status, 'paid');
  assert.equal(f.db.prepare('SELECT amount_minor FROM payment_receipts WHERE id=?').get(receipt.id).amount_minor, proof.amountMinor);
});

test('failed proof acceptance rolls back the receipt and invoice balance update', () => {
  const f = fixture();
  f.payments.retention('admin', f.company, 14);
  f.payments.setMethodStatus('admin', f.company, f.method.id, true);
  const order = checkout(f, 'buyer', 'payment-order-rollback-001');
  const proof = f.payments.submitProof('buyer', f.company, order.sales_invoice_id, f.method.id, 'bank-reference-rollback');
  f.db.exec(`CREATE TRIGGER fail_proof_acceptance BEFORE UPDATE OF status ON customer_payment_proofs
    WHEN OLD.id='${proof.id}' AND NEW.status='accepted'
    BEGIN SELECT RAISE(ABORT,'forced proof acceptance failure'); END`);

  assert.throws(() => f.payments.review('reviewer', f.company, proof.id, { decision: 'accepted', verifiedReceived: true, receivedReference: 'QA-statement-reference' }), /forced proof acceptance failure/);
  f.db.exec('DROP TRIGGER fail_proof_acceptance');
  assert.equal(f.db.prepare('SELECT status FROM customer_payment_proofs WHERE id=?').get(proof.id).status, 'pending');
  assert.equal(f.db.prepare('SELECT paid_minor FROM sales_invoices WHERE id=?').get(order.sales_invoice_id).paid_minor, 0);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM payment_receipts WHERE invoice_id=?').get(order.sales_invoice_id).n, 0);
});


test('expired proofs cannot be accepted; purge deletes them and redacts audit identity idempotently', () => {
  const f = fixture();
  f.payments.retention('admin', f.company, 1);
  f.payments.setMethodStatus('admin', f.company, f.method.id, true);
  const order = checkout(f, 'buyer', 'payment-order-expire-001');
  const proof = f.payments.submitProof('buyer', f.company, order.sales_invoice_id, f.method.id, 'bank-reference-expire');

  // This in-memory-only clock simulation bypasses the immutable timestamp trigger.
  f.db.exec('DROP TRIGGER customer_payment_proof_immutable_financial');
  f.db.prepare('UPDATE customer_payment_proofs SET expires_at=? WHERE id=?')
    .run('2000-01-01T00:00:00.000Z', proof.id);
  assert.throws(() => f.payments.review('reviewer', f.company, proof.id, { decision: 'accepted', verifiedReceived: true, receivedReference: 'QA-statement-reference' }), { status: 409 });

  const before = f.db.prepare(`SELECT actor_user_id,metadata_json FROM audit_log
    WHERE entity_type='customer_payment_proof' AND entity_id=?`).get(proof.id);
  assert.equal(before.actor_user_id, 'buyer');
  assert.equal(f.payments.purgeExpiredProofs(), 1);
  assert.equal(f.db.prepare('SELECT 1 FROM customer_payment_proofs WHERE id=?').get(proof.id), undefined);
  const after = f.db.prepare(`SELECT actor_user_id,metadata_json FROM audit_log
    WHERE entity_type='customer_payment_proof' AND entity_id=?`).get(proof.id);
  assert.equal(after.actor_user_id, null);
  assert.deepEqual(JSON.parse(after.metadata_json), { retention: 'expired' });
  assert.equal(f.payments.purgeExpiredProofs(), 0);
});

test('payment intent is scoped, idempotent, returns awaiting verification, and deduplicates provider events', () => {
  const f = fixture();
  f.payments.retention('admin', f.company, 30);
  f.payments.setMethodStatus('admin', f.company, f.method.id, true);
  const order = checkout(f, 'buyer', 'payment-intent-order-001');
  const intents = new PaymentIntentsService(f.store, f.accounting);
  const intent = intents.create('buyer', f.company, order.sales_invoice_id, f.method.id);
  assert.equal(intent.amountMinor, 1250);
  assert.equal(intent.status, 'awaiting_user_action');
  assert.equal(intents.create('buyer', f.company, order.sales_invoice_id, f.method.id).id, intent.id);
  const attempt = intents.createAttempt('buyer', f.company, intent.id, 'com.example.wallet');
  assert.match(attempt.returnUri, /intent_id=/);
  assert.equal(intents.markReturned('buyer', f.company, intent.id).status, 'returned');
  assert.throws(() => intents.webhook('test-provider', { eventId: 'evt-001', intentId: intent.id, status: 'succeeded' }), /requires amount currency and external reference/);
  const evidence = {eventId:'evt-001', intentId:intent.id, status:'succeeded', amountMinor:1250, currency:'JOD', externalReference:'QA-provider-001'};
  assert.deepEqual(intents.webhook('test-provider', evidence), { accepted: true, duplicate: false, intentId: intent.id, status: 'succeeded', accountingPosting: 'pending_reconciliation' });
  assert.deepEqual(intents.webhook('test-provider', evidence), { accepted: true, duplicate: true, intentId: intent.id, accountingPosting: 'pending_reconciliation' });
  assert.throws(() => intents.webhook('test-provider', {...evidence, externalReference:'QA-provider-different'}), /reused with different evidence/);
  assert.equal(f.db.prepare('SELECT status FROM payment_intents WHERE id=?').get(intent.id).status, 'succeeded');
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM payment_receipts WHERE invoice_id=?').get(order.sales_invoice_id).n, 0);
});

test('delayed failed and pending webhooks cannot downgrade a succeeded payment intent', () => {
  const f = fixture();
  f.payments.retention('admin', f.company, 30);
  f.payments.setMethodStatus('admin', f.company, f.method.id, true);
  const order = checkout(f, 'buyer', 'payment-intent-stale-events-001');
  const intents = new PaymentIntentsService(f.store, f.accounting);
  const intent = intents.create('buyer', f.company, order.sales_invoice_id, f.method.id);
  const attempt = intents.createAttempt('buyer', f.company, intent.id, 'com.example.wallet');

  assert.equal(intents.webhook('test-provider', { eventId: 'evt-success-first', intentId: intent.id, status: 'succeeded', amountMinor: intent.amountMinor, currency: intent.currency, externalReference: 'QA-provider-first' }).status, 'succeeded');
  assert.equal(intents.webhook('test-provider', { eventId: 'evt-delayed-failure', intentId: intent.id, status: 'failed' }).status, 'succeeded');
  assert.equal(intents.webhook('test-provider', { eventId: 'evt-delayed-pending', intentId: intent.id, status: 'pending_provider' }).status, 'succeeded');

  assert.equal(f.db.prepare('SELECT status FROM payment_intents WHERE id=?').get(intent.id).status, 'succeeded');
  assert.equal(f.db.prepare('SELECT status FROM payment_attempts WHERE id=?').get(attempt.id).status, 'succeeded');
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM payment_provider_events WHERE intent_id=?').get(intent.id).n, 3);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM payment_receipts WHERE invoice_id=?').get(order.sales_invoice_id).n, 0);
});
