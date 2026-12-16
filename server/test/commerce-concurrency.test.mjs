import {configureFixtureDelivery} from './reviewed-checkout-fixture.mjs';
import {DeliveryCategoriesService} from '../dist/shipping/delivery-categories.service.js';
import { createFixtureAddress } from './canonical-address-fixture.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { AccountingService } from '../dist/accounting/accounting.service.js';
import { InventoryService } from '../dist/accounting/inventory.service.js';
import { CommerceService } from '../dist/commerce/commerce.service.js';
import { DatabaseService } from '../dist/database.service.js';
import { MarketplaceCommissionService } from '../dist/marketplace/marketplace-commission.service.js';
import { MarketplaceOfferService } from '../dist/marketplace/marketplace-offer.service.js';
import { SalesService } from '../dist/accounting/sales.service.js';
import { grantCompanyRole } from './company-role-fixtures.mjs';

const COMPANY = 'company-1';
const WAREHOUSE = 'warehouse-company1-main';
const stores = [];
const tempDirs = [];

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'alaber-checkout-race-'));
  tempDirs.push(directory);
  const databasePath = join(directory, 'commerce.sqlite');
  const store = new DatabaseService(databasePath);
  stores.push(store);
  const db = store.database;
  db.prepare("UPDATE companies SET functional_currency='JOD' WHERE id=?").run(COMPANY);
  for (const [id, email] of [['race-user-1', 'race1@example.test'], ['race-user-2', 'race2@example.test']]) {
    db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES(?,?,'hash',?,'active')").run(id, email, id);
    grantCompanyRole(db, id, 'role-customer', COMPANY);
  }
  db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('race-stock-manager','race-stock@example.test','hash','Stock Manager','active')").run();
  grantCompanyRole(db, 'race-stock-manager', 'role-inventory-manager', COMPANY);
  db.exec(`INSERT INTO categories(id,slug,name_ar) VALUES('race-category','race-care','عناية');
    INSERT INTO price_lists(id,code,name,currency,is_default) VALUES('race-price','race','Race','JOD',1);
    INSERT INTO products(id,category_id,sku,slug,name_ar,status) VALUES('race-product','race-category','RACE-1','race-product','منتج اختبار','active');
    INSERT INTO product_variants(id,product_id,sku,name) VALUES('race-variant','race-product','RACE-1-A','واحد');
    INSERT INTO product_prices(price_list_id,variant_id,amount_minor) VALUES('race-price','race-variant',500);`);
  const accounting = new AccountingService(store);
  new InventoryService(store, accounting).receive('race-stock-manager', COMPANY, WAREHOUSE,
    { type: 'opening', reference: 'Concurrency fixture', idempotencyKey: 'race-stock-open-00001',
      lines: [{ variantId: 'race-variant', quantity: 10, unitCostMinor: 200 }] });
  const commerce = new CommerceService(store, new SalesService(store, accounting),
    new MarketplaceOfferService(store, accounting), new MarketplaceCommissionService(store, accounting), new DeliveryCategoriesService(store, accounting), accounting);
  const addresses = {};
  for (const userId of ['race-user-1', 'race-user-2']) {
    addresses[userId] = createFixtureAddress(commerce, userId, { recipient: userId, phone: '+962700000001',
      countryCode: 'JO', city: 'Amman', addressLine: 'Concurrency test only' }).id;
  }
  return { databasePath, db, store, commerce, addresses, accounting };
}

afterEach(() => {
  while (stores.length) stores.pop().onModuleDestroy();
  while (tempDirs.length) rmSync(tempDirs.pop(), { recursive: true, force: true });
});

function concurrentCheckouts(requests, databasePath, commerce) {
  const delivery = configureFixtureDelivery(commerce, COMPANY);
  const participants = requests.map((request) => {
    const quote = commerce.checkoutQuote(request.userId, COMPANY, WAREHOUSE, delivery);
    const worker = new Worker(new URL('./commerce-checkout-worker.mjs', import.meta.url), {
      workerData: { ...request, delivery, quoteHash: quote.quoteHash, cartRevision: quote.cartRevision, databasePath, companyId: COMPANY, warehouseId: WAREHOUSE },
    });
    let readyResolve;
    let resultResolve;
    let readyReject;
    let resultReject;
    let ready = false;
    let result = false;
    const readyPromise = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
    const resultPromise = new Promise((resolve, reject) => { resultResolve = resolve; resultReject = reject; });
    const exitPromise = new Promise((resolve, reject) => {
      worker.on('exit', (code) => {
        if (code !== 0) reject(new Error(`Checkout worker exited with code ${code}`));
        else if (!result) reject(new Error('Checkout worker exited without a result'));
        else resolve();
      });
    });
    worker.on('message', (message) => {
      if (message.type === 'ready') { ready = true; readyResolve(); }
      if (message.type === 'result') { result = true; resultResolve(message.result); }
    });
    worker.on('error', (error) => { readyReject(error); resultReject(error); });
    return { worker, readyPromise, resultPromise, exitPromise, isReady: () => ready };
  });
  return Promise.all(participants.map((participant) => participant.readyPromise))
    .then(() => {
      assert.ok(participants.every((participant) => participant.isReady()), 'both independent connections must reach the barrier');
      for (const participant of participants) participant.worker.postMessage({ type: 'start' });
    })
    .then(() => Promise.all(participants.map((participant) => participant.resultPromise)))
    .then(async (results) => { await Promise.all(participants.map((participant) => participant.exitPromise)); return results; });
}

test('independent SQLite connections replay one concurrent idempotent checkout exactly once', async () => {
  const { databasePath, db, commerce, addresses } = fixture();
  commerce.setCartItem('race-user-1', 'race-variant', 2, COMPANY, WAREHOUSE);
  const results = await concurrentCheckouts([
    { userId: 'race-user-1', addressId: addresses['race-user-1'], idempotencyKey: 'race-order-same-0001' },
    { userId: 'race-user-1', addressId: addresses['race-user-1'], idempotencyKey: 'race-order-same-0001' },
  ], databasePath, commerce);
  assert.ok(results.every((result) => result.ok));
  assert.equal(results[0].orderId, results[1].orderId);
  assert.equal(db.prepare('SELECT count(*) AS n FROM orders').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM sales_invoices').get().n, 1);
  assert.equal(db.prepare("SELECT on_hand,reserved FROM inventory_balances WHERE company_id=? AND warehouse_id=? AND variant_id='race-variant'").get(COMPANY, WAREHOUSE).on_hand, 8);
  assert.equal(db.prepare("SELECT on_hand,reserved FROM inventory_balances WHERE company_id=? AND warehouse_id=? AND variant_id='race-variant'").get(COMPANY, WAREHOUSE).reserved, 0);
});

test('independent checkouts with different keys cannot oversell the final stock unit', async () => {
  const { databasePath, db, commerce, addresses, accounting } = fixture();
  new InventoryService(stores[stores.length - 1], accounting).adjust('race-stock-manager', COMPANY, WAREHOUSE,
    { direction: 'decrease', reference: 'Limit fixture stock', variantId: 'race-variant', quantity: 9,
      idempotencyKey: 'race-stock-adjust-0001' });
  commerce.setCartItem('race-user-1', 'race-variant', 1, COMPANY, WAREHOUSE);
  commerce.setCartItem('race-user-2', 'race-variant', 1, COMPANY, WAREHOUSE);
  const results = await concurrentCheckouts([
    { userId: 'race-user-1', addressId: addresses['race-user-1'], idempotencyKey: 'race-order-u1-00001' },
    { userId: 'race-user-2', addressId: addresses['race-user-2'], idempotencyKey: 'race-order-u2-00001' },
  ], databasePath, commerce);
  assert.equal(results.filter((result) => result.ok).length, 1);
  assert.deepEqual(results.filter((result) => !result.ok).map((result) => result.status), [409]);
  assert.equal(db.prepare('SELECT count(*) AS n FROM orders').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM sales_invoices').get().n, 1);
  const balance = db.prepare("SELECT on_hand,reserved FROM inventory_balances WHERE company_id=? AND warehouse_id=? AND variant_id='race-variant'").get(COMPANY, WAREHOUSE);
  assert.deepEqual({ ...balance }, { on_hand: 0, reserved: 0 });
});
