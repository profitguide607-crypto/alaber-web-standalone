import { DeliveryCategoriesService } from '../dist/shipping/delivery-categories.service.js';
import { reviewedFixtureCheckout } from './reviewed-checkout-fixture.mjs';
import { createFixtureAddress } from './canonical-address-fixture.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { DatabaseService } from '../dist/database.service.js';
import { CommerceService } from '../dist/commerce/commerce.service.js';
import { AccountingService } from '../dist/accounting/accounting.service.js';
import { SalesService } from '../dist/accounting/sales.service.js';
import { InventoryService } from '../dist/accounting/inventory.service.js';
import { MarketplaceOfferService } from '../dist/marketplace/marketplace-offer.service.js';
import { MarketplaceCommissionService } from '../dist/marketplace/marketplace-commission.service.js';
import { CustomerReceiptService } from '../dist/commerce/customer-receipt.service.js';
import { grantCompanyRole } from './company-role-fixtures.mjs';
const stores=[];
function setup({guest=false,quantity=2}={}) {
  const store=new DatabaseService(':memory:');stores.push(store);const db=store.database;
  db.prepare("UPDATE companies SET functional_currency='JOD' WHERE id='company-1'").run();
  for(const id of ['buyer','other','manager','accountant','stock']) {
    db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES(?,?,'hash',?,'active')").run(id,`${id}@test.invalid`,id);
    grantCompanyRole(db,id,id==='accountant'?'role-accountant':id==='manager'?'role-order-manager':id==='stock'?'role-inventory-manager':'role-customer');
    db.prepare('INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES(?,?)').run(id,'company-1');
  }
  db.exec(`INSERT INTO categories(id,slug,name_ar) VALUES('cat','receipt-cat','العناية');
    INSERT INTO price_lists(id,code,name,currency,is_default) VALUES('pl','default','Default','JOD',1);
    INSERT INTO products(id,category_id,sku,slug,name_ar,status) VALUES('p','cat','SKU1','product','منتج','active');
    INSERT INTO product_variants(id,product_id,sku,name) VALUES('v','p','SKU1','منتج');
    INSERT INTO product_prices(price_list_id,variant_id,amount_minor) VALUES('pl','v',1250);`);
  const accounting=new AccountingService(store);
  new InventoryService(store,accounting).receive('stock','company-1','warehouse-company1-main',
    {type:'opening',reference:'receipt fixture opening',idempotencyKey:'receipt-stock-opening-0001',lines:[{variantId:'v',quantity:10,unitCostMinor:500}]});
  const sales=new SalesService(store,accounting);
  const service=new CommerceService(store,sales,new MarketplaceOfferService(store,accounting),new MarketplaceCommissionService(store,accounting), new DeliveryCategoriesService(store, accounting), accounting);
  const receipts=new CustomerReceiptService(store,accounting);
  let order,session;
  if(guest) {
    session=service.createGuestSession('company-1','warehouse-company1-main');
    service.setGuestCartItem(session.sessionToken,'v',quantity);
    order=service.checkoutGuest(session.sessionToken,'receipt-guest-checkout-0001',{
      recipient:'Guest Buyer',phone:'same@example.test',countryCode:'JO',city:'Amman',addressLine:'Test street 123'},undefined,undefined,'on_receipt_v1');
  } else {
    const address=createFixtureAddress(service, 'buyer',{recipient:'Buyer',phone:'+962790000000',countryCode:'JO',city:'Amman',addressLine:'Test street 123'});
    service.setCartItem('buyer','v',quantity,'company-1','warehouse-company1-main');
    order=reviewedFixtureCheckout(service, 'buyer',address.id,'receipt-checkout-0001','company-1','warehouse-company1-main',undefined,undefined,undefined,undefined,'on_receipt_v1');
  }
  grantCompanyRole(db,'accountant','role-credit-manager');
  function approveCredit() {
    const application=accounting.applyCredit('buyer','company-1',{requestedLimitMinor:5000,businessName:'Receipt QA'});
    accounting.reviewCredit('accountant','company-1',application.id,'approved',5000,30);
  }
  function ship() {for(const status of ['confirmed','processing','shipped'])service.changeStatus('manager',order.id,status);}
  function pay(amount=order.total_minor) {return accounting.recordReceipt('accountant','company-1',{invoiceId:order.sales_invoice_id,amountMinor:amount,method:'cash',idempotencyKey:'receipt-test-payment-0001'});}
  function balance(key) {return db.prepare(`SELECT COALESCE(sum(l.debit_minor-l.credit_minor),0) AS n FROM journal_lines l
    JOIN journal_entries j ON j.id=l.journal_entry_id JOIN accounts a ON a.id=l.account_id
    WHERE j.company_id='company-1' AND j.status='posted' AND a.system_key=?`).get(key).n;}
  return {store,db,service,receipts,order,session,ship,pay,balance,approveCredit};
}
afterEach(()=>{while(stores.length)stores.pop().onModuleDestroy();});
test('opted-in checkout only moves inventory to transit, not revenue or COGS',()=>{
  const f=setup();assert.equal(f.balance('sales'),0);assert.equal(f.balance('cogs'),0);assert.equal(f.balance('inventory_transit'),1000);
});
test('credit customer receipt posts actual invoice totals and COGS, without duplicates',()=>{
  const f=setup();f.ship();
  assert.throws(()=>f.receipts.confirmUser('buyer',f.order.id,{mode:'credit',undertaking:'Pay balance'}),/Approved customer credit is required/);
  f.approveCredit();
  f.receipts.confirmUser('buyer',f.order.id,{mode:'credit',undertaking:'I undertake to pay the balance'});
  assert.equal(f.balance('sales'),-2500);assert.equal(f.balance('cogs'),1000);assert.equal(f.balance('inventory_transit'),0);
  const count=f.db.prepare('SELECT count(*) AS n FROM journal_entries').get().n;
  f.receipts.confirmUser('buyer',f.order.id,{mode:'credit',undertaking:'I undertake to pay the balance'});
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM journal_entries').get().n,count);
  assert.equal(f.db.prepare('SELECT status FROM orders WHERE id=?').get(f.order.id).status,'delivered');
});
test('prepayment credits advances and paid receipt releases liability without repeating cash',()=>{
  const f=setup();f.pay();assert.equal(f.balance('customer_advances'),-2500);assert.equal(f.balance('sales'),0);
  const cash=f.balance('cash');f.ship();f.receipts.confirmUser('buyer',f.order.id,{mode:'paid'});
  assert.equal(f.balance('customer_advances'),0);assert.equal(f.balance('cash'),cash);assert.equal(f.balance('sales'),-2500);
});
test('partial prepayment recognizes only remaining customer receivable',()=>{
  const f=setup();f.approveCredit();f.pay(500);f.ship();f.receipts.confirmUser('buyer',f.order.id,{mode:'credit',undertaking:'أتعهد بسداد الرصيد'});
  const row=f.db.prepare(`SELECT sum(l.debit_minor-l.credit_minor) AS n FROM journal_lines l JOIN accounts a ON a.id=l.account_id WHERE a.system_key='customer:buyer'`).get();
  assert.equal(row.n,2000);assert.equal(f.balance('customer_advances'),0);
});
test('cannot claim paid without receipt or acknowledge before dispatch',()=>{
  const f=setup();assert.throws(()=>f.receipts.confirmUser('buyer',f.order.id,{mode:'credit',undertaking:'تعهد السداد'}));
  f.ship();assert.throws(()=>f.receipts.confirmUser('buyer',f.order.id,{mode:'paid'}));assert.equal(f.balance('sales'),0);
});
test('another user cannot acknowledge or read guest order using guessed id',()=>{
  const f=setup({guest:true});f.ship();
  assert.throws(()=>f.receipts.confirmUser('other',f.order.id,{mode:'credit',undertaking:'تعهد'}));
  const second=f.service.createGuestSession('company-1','warehouse-company1-main');
  assert.throws(()=>f.receipts.confirmGuest(second.sessionToken,f.order.id,{mode:'credit',undertaking:'تعهد'}));
});
test('guest token authorizes only its own receipt, with no password',()=>{
  const f=setup({guest:true});f.pay();f.ship();
  const other=f.service.createGuestSession('company-1','warehouse-company1-main');
  assert.throws(()=>f.receipts.confirmGuest(other.sessionToken,f.order.id,{mode:'paid'}),error=>error?.getStatus?.()===404);
  f.receipts.confirmGuest(f.session.sessionToken,f.order.id,{mode:'paid'});
  assert.equal(f.balance('sales'),-2500);assert.equal(f.db.prepare('SELECT count(*) AS n FROM customer_order_receipts').get().n,1);
});
test('staff generic status endpoint cannot bypass customer acknowledgement on opted-in orders',()=>{
  const f=setup();f.ship();assert.throws(()=>f.service.changeStatus('manager',f.order.id,'delivered'));
  assert.equal(f.balance('sales'),0);
});
test('recognition failure rolls back receipt and delivered status',()=>{
  const f=setup();f.approveCredit();f.ship();f.db.exec(`CREATE TRIGGER fail_customer_recognition BEFORE INSERT ON journal_entries
    WHEN NEW.source_type='customer_receipt' BEGIN SELECT RAISE(ABORT,'injected posting failure'); END;`);
  assert.throws(()=>f.receipts.confirmUser('buyer',f.order.id,{mode:'credit',undertaking:'تعهد بالسداد'}),/injected posting failure/);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM customer_order_receipts').get().n,0);
  assert.equal(f.db.prepare('SELECT status FROM orders WHERE id=?').get(f.order.id).status,'shipped');assert.equal(f.balance('sales'),0);
});
