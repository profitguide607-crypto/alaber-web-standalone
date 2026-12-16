import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { grantCompanyRole } from './company-role-fixtures.mjs';
import { AccountingService } from '../dist/accounting/accounting.service.js';
import { InventoryService } from '../dist/accounting/inventory.service.js';
import { SalesService } from '../dist/accounting/sales.service.js';
import { DatabaseService } from '../dist/database.service.js';

const stores = [];
const COMPANY = 'company-1';
const WAREHOUSE = 'warehouse-company1-main';
const CUSTOMER = 'customer:user:u1:company-1';

function fixture() {
  const store = new DatabaseService(':memory:');
  stores.push(store);
  const db = store.database;
  db.prepare("UPDATE companies SET functional_currency='JOD' WHERE id=?").run(COMPANY);
  db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('u1','one@example.test','hash','u1','active')").run();
  grantCompanyRole(db, 'u1', 'role-customer');
  db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('stock-manager','stock@example.test','hash','Stock Manager','active')").run();
  grantCompanyRole(db, 'stock-manager', 'role-inventory-manager');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('stock-manager',?)").run(COMPANY);
  db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('accountant','acct@example.test','hash','Accountant','active')").run();
  grantCompanyRole(db, 'accountant', 'role-accountant');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('accountant',?)").run(COMPANY);
  db.exec(`INSERT INTO categories(id,slug,name_ar) VALUES('c','skin','العناية');
    INSERT INTO price_lists(id,code,name,currency,is_default) VALUES('pl','default','Default','JOD',1);
    INSERT INTO products(id,category_id,sku,slug,name_ar,status) VALUES('p','c','SER-1','serum','سيروم','active');
    INSERT INTO product_variants(id,product_id,sku,name) VALUES('v','p','SER-1-30','30 مل');
    INSERT INTO product_prices(price_list_id,variant_id,amount_minor) VALUES('pl','v',1250);`);
  const accounting = new AccountingService(store);
  new InventoryService(store, accounting).receive('stock-manager', COMPANY, WAREHOUSE, {
    type: 'opening',
    reference: 'manual credit test opening',
    idempotencyKey: 'manual-credit-stock-opening-01',
    lines: [{ variantId: 'v', quantity: 10, unitCostMinor: 500 }],
  });
  return { store, sales: new SalesService(store, accounting), accounting };
}

afterEach(() => {
  while (stores.length) stores.pop().onModuleDestroy();
});

test('manual credit requires an approved credit account, enforces the limit, and preserves original terms', () => {
  const { store, sales, accounting } = fixture();
  const db = store.database;
  const issue = (paymentMethod, amount, idempotencyKey) => sales.createManualInvoice('accountant', COMPANY, {
    warehouseId: WAREHOUSE,
    customerId: CUSTOMER,
    paymentMethod,
    idempotencyKey,
    lines: [{ variantId: 'v', quantity: 1, unitPriceMinor: amount }],
  });

  assert.throws(() => issue('credit', 900, 'manual-cash-customer-credit-01'), { status: 403 });
  assert.equal(db.prepare('SELECT count(*) AS n FROM sales_invoices').get().n, 0);
  db.prepare(`INSERT OR REPLACE INTO customer_credit_profiles(customer_id,status,requested_limit_minor,approved_limit_minor,
    terms_days,reviewed_by,reviewed_at) VALUES(?,'approved',1000,1000,30,'accountant','2026-10-24T00:00:00.000Z')`).run(CUSTOMER);
  db.prepare("UPDATE customers SET customer_type='credit',credit_status='approved' WHERE id=?").run(CUSTOMER);

  assert.throws(() => issue('credit', 1200, 'manual-credit-over-limit-01'), { status: 409 });
  assert.equal(db.prepare('SELECT count(*) AS n FROM sales_invoices').get().n, 0);
  const invoice = issue('credit', 900, 'manual-credit-approved-0001');
  assert.equal(invoice.paymentMethod, 'credit');
  assert.equal(invoice.status, 'issued');
  accounting.recordReceipt('accountant', COMPANY, {
    invoiceId: invoice.id,
    amountMinor: 900,
    method: 'cash',
    idempotencyKey: 'manual-later-cash-receipt-001',
  });

  const cash = sales.invoiceReport('accountant', COMPANY, { sourceType: 'manual_admin', paymentMethod: 'cash' });
  const credit = sales.invoiceReport('accountant', COMPANY, { sourceType: 'manual_admin', paymentMethod: 'credit' });
  assert.equal(cash.some((row) => row.id === invoice.id), false);
  assert.equal(credit.find((row) => row.id === invoice.id)?.payment_method, 'credit');
  assert.equal(credit.find((row) => row.id === invoice.id)?.status, 'paid');
});
