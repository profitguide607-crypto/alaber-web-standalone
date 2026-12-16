import { DeliveryCategoriesService } from '../dist/shipping/delivery-categories.service.js';
import { reviewedFixtureCheckout } from './reviewed-checkout-fixture.mjs';
import { createFixtureAddress } from './canonical-address-fixture.mjs';
import assert from 'node:assert/strict';
import { grantCompanyRole } from './company-role-fixtures.mjs';
import { createHash } from 'node:crypto';
import { afterEach, test } from 'node:test';
import { DatabaseService } from '../dist/database.service.js';
import { CommerceService } from '../dist/commerce/commerce.service.js';
import { AccountingService } from '../dist/accounting/accounting.service.js';
import { SalesService } from '../dist/accounting/sales.service.js';
import { TaxPolicyService } from '../dist/accounting/tax-policy.service.js';
import { InventoryService } from '../dist/accounting/inventory.service.js';
import { CurrencyService } from '../dist/accounting/currency.service.js';
import { BankAccountsService } from '../dist/accounting/bank-accounts.service.js';
import { MarketplaceOfferService } from '../dist/marketplace/marketplace-offer.service.js';
import { MarketplaceCommissionService } from '../dist/marketplace/marketplace-commission.service.js';

const stores=[];
function fixture() {
  const store=new DatabaseService(':memory:'); stores.push(store);
  const db=store.database;
  db.prepare("UPDATE companies SET functional_currency='JOD' WHERE id='company-1'").run();
  for(const [id,email] of [['u1','one@example.test'],['u2','two@example.test']]) {
    db.prepare(`INSERT INTO users(id,email,password_hash,display_name,status) VALUES(?,?, 'hash',?,'active')`).run(id,email,id);
    grantCompanyRole(db,id,'role-customer');
  }
  grantCompanyRole(db,'u2','role-order-manager');
  db.exec(`INSERT INTO categories(id,slug,name_ar) VALUES('c','skin','العناية');
    INSERT INTO price_lists(id,code,name,currency,is_default) VALUES('pl','default','Default','JOD',1);
    INSERT INTO products(id,category_id,sku,slug,name_ar,status) VALUES('p','c','SER-1','serum','سيروم','active');
    INSERT INTO product_variants(id,product_id,sku,name) VALUES('v','p','SER-1-30','30 مل');
    INSERT INTO product_prices(price_list_id,variant_id,amount_minor) VALUES('pl','v',1250);`);
  const accounting=new AccountingService(store);
  db.prepare(`INSERT INTO users(id,email,password_hash,display_name,status) VALUES('stock-manager','stock@example.test','hash','Stock Manager','active')`).run();
  grantCompanyRole(db,'stock-manager','role-inventory-manager');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('stock-manager','company-1')").run();
  db.prepare(`INSERT INTO users(id,email,password_hash,display_name,status) VALUES('accountant','acct@example.test','hash','Accountant','active')`).run();
  grantCompanyRole(db,'accountant','role-accountant');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('accountant','company-1')").run();
  new InventoryService(store,accounting).receive('stock-manager','company-1','warehouse-company1-main',
    {type:'opening',reference:'commerce test opening',idempotencyKey:'commerce-stock-opening-00001',lines:[{variantId:'v',quantity:10,unitCostMinor:500}]});
  const sales=new SalesService(store,accounting);
  return {store,service:new CommerceService(store,sales,new MarketplaceOfferService(store,accounting),new MarketplaceCommissionService(store,accounting), new DeliveryCategoriesService(store, accounting), accounting),sales,accounting};
}
afterEach(()=>{while(stores.length) stores.pop().onModuleDestroy();});
const COMPANY='company-1',WAREHOUSE='warehouse-company1-main';
function addCart(service,userId,quantity){return service.setCartItem(userId,'v',quantity,COMPANY,WAREHOUSE);}
function settleOrder(accounting,order,key){return accounting.recordReceipt('accountant',COMPANY,{invoiceId:order.sales_invoice_id,amountMinor:order.total_minor,method:'cash',idempotencyKey:key});}

test('checkout issues a balanced official invoice, consumes warehouse stock and is idempotent',()=>{
  const {store,service}=fixture();
  const db=store.database;
  db.prepare("INSERT INTO cost_centers(id,company_id,code,name_ar,name_en,center_type) VALUES('commerce-branch','company-1','CM-BR','فرع التجارة','Commerce Branch','branch')").run();
  db.prepare("UPDATE warehouses SET cost_center_id='commerce-branch' WHERE id='warehouse-company1-main'").run();
  const address=createFixtureAddress(service, 'u1',{recipient:'Buyer',phone:'+962700000000',countryCode:'JO',city:'Amman',addressLine:'Test street 123'});
  addCart(service,'u1',2);
  const key='order-key-00000001';
  const order=reviewedFixtureCheckout(service, 'u1',address.id,key,COMPANY,WAREHOUSE);
  assert.equal(order.company_id,COMPANY);
  assert.equal(order.total_minor,2500);
  assert.equal(order.invoice_status,'issued');
  assert.ok(order.invoice_number);
  const snapshot=JSON.parse(order.address_snapshot);
  db.prepare('UPDATE customer_addresses SET recipient=?,address_line=? WHERE id=?').run('Changed Buyer','Changed Address',address.id);
  const managerDetail=service.orderDetailForManager('u2',order.id);
  assert.equal(managerDetail.company_id,COMPANY);
  assert.deepEqual(JSON.parse(managerDetail.address_snapshot),snapshot);
  assert.equal(store.database.prepare("SELECT on_hand FROM inventory_balances WHERE company_id=? AND warehouse_id=? AND variant_id='v'").get(COMPANY,WAREHOUSE).on_hand,8);
  const journal=store.database.prepare(`SELECT sum(l.debit_minor) AS debit,sum(l.credit_minor) AS credit
    FROM sales_invoices i JOIN journal_lines l ON l.journal_entry_id=i.journal_entry_id WHERE i.id=?`).get(order.sales_invoice_id);
  assert.equal(journal.debit,journal.credit);
  assert.equal(journal.debit,3500);
  assert.equal(db.prepare('SELECT count(*) AS n FROM journal_lines WHERE journal_entry_id=(SELECT journal_entry_id FROM sales_invoices WHERE id=?) AND cost_center_id=?').get(order.sales_invoice_id,'commerce-branch').n,4);
  const retry=reviewedFixtureCheckout(service, 'u1',address.id,key,COMPANY,WAREHOUSE);
  assert.equal(retry.id,order.id);
  assert.equal(store.database.prepare('SELECT count(*) AS n FROM sales_invoices').get().n,1);
  assert.throws(()=>reviewedFixtureCheckout(service, 'u1','different-address',key,COMPANY,WAREHOUSE),{status:409});
});

test('store checkout provisions an unlinked shopper only in the selected company',()=>{
  const {store,service}=fixture();
  const db=store.database;
  db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('shopper-without-membership','shopper@example.test','hash','Shopper','active')").run();
  assert.equal(db.prepare('SELECT count(*) AS n FROM customers WHERE user_id=?').get('shopper-without-membership').n,0);
  const address=createFixtureAddress(service, 'shopper-without-membership',{recipient:'Shopper',phone:'+962700000002',countryCode:'JO',city:'Amman',addressLine:'Store test street 1'});
  addCart(service,'shopper-without-membership',1);
  const order=reviewedFixtureCheckout(service, 'shopper-without-membership',address.id,'order-scoped-customer-0001',COMPANY,WAREHOUSE);
  assert.equal(order.company_id,COMPANY);
  assert.equal(db.prepare('SELECT count(*) AS n FROM customers WHERE user_id=? AND company_id=?').get('shopper-without-membership',COMPANY).n,1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM customers WHERE user_id=? AND company_id=?').get('shopper-without-membership','company-2').n,0);
});

test('manual admin invoice uses the official ledger and stock path without duplicating store orders',()=>{
  const {store,sales}=fixture();
  const db=store.database;
  const key='manual-admin-key-00001';
  const customer='customer:user:u1:company-1';
  const result=sales.createManualInvoice('accountant','company-1',{
    warehouseId:'warehouse-company1-main',customerId:customer,paymentMethod:'cash',idempotencyKey:key,
    lines:[{variantId:'v',quantity:2,unitPriceMinor:1500}],
  });
  assert.equal(result.sourceType,'manual_admin');
  assert.equal(result.paymentMethod,'cash');
  assert.equal(result.status,'paid');
  assert.ok(result.receiptId);
  const invoice=db.prepare('SELECT source_type,status,total_minor,paid_minor FROM sales_invoices WHERE id=?').get(result.id);
  assert.deepEqual({...invoice},{source_type:'manual_admin',status:'paid',total_minor:3000,paid_minor:3000});
  assert.equal(db.prepare('SELECT source_type FROM orders WHERE id=(SELECT order_id FROM sales_invoices WHERE id=?)').get(result.id).source_type,'manual_admin');
  assert.equal(db.prepare("SELECT on_hand FROM inventory_balances WHERE company_id='company-1' AND warehouse_id='warehouse-company1-main' AND variant_id='v'").get().on_hand,8);
  const balance=db.prepare('SELECT COALESCE(sum(debit_minor),0) debit,COALESCE(sum(credit_minor),0) credit FROM journal_lines WHERE journal_entry_id IN (SELECT journal_entry_id FROM sales_invoices WHERE id=? UNION SELECT journal_entry_id FROM payment_receipts WHERE invoice_id=?)').get(result.id,result.id);
  assert.equal(balance.debit,balance.credit);
  assert.equal(balance.debit,7000);
  assert.equal(db.prepare("SELECT count(*) n FROM sales_invoices WHERE source_type='store_order'").get().n,0);
  assert.deepEqual(sales.createManualInvoice('accountant','company-1',{
    warehouseId:'warehouse-company1-main',customerId:customer,paymentMethod:'cash',idempotencyKey:key,
    lines:[{variantId:'v',quantity:2,unitPriceMinor:1500}],
  }),result);
  assert.equal(db.prepare('SELECT count(*) n FROM sales_invoices').get().n,1);
  const report=sales.invoiceReport('accountant','company-1',{sourceType:'manual_admin',customerId:customer,variantId:'v',paymentMethod:'cash',from:'2000-01-01',to:'2999-12-31'});
  assert.equal(report.length,1);
  assert.equal(report[0].source_type,'manual_admin');
  assert.equal(report[0].payment_method,'cash');
  assert.throws(()=>sales.invoiceReport('accountant','company-1',{from:'20-01-01'}),{status:400});
  assert.throws(()=>sales.createManualInvoice('accountant','company-1',{
    warehouseId:'warehouse-company1-main',customerId:customer,paymentMethod:'cash',idempotencyKey:'manual-admin-key-00002',
    lines:[{variantId:'v',quantity:20,unitPriceMinor:100}],
  }),{status:409});
  assert.equal(db.prepare('SELECT count(*) n FROM sales_invoices').get().n,1);
});

test('manual invoice options work for an accounting writer without inventory permission and reject customers',()=>{
  const {store,sales}=fixture();
  const db=store.database;
  assert.equal(db.prepare(`SELECT 1 FROM user_company_roles ur JOIN role_permissions rp ON rp.role_id=ur.role_id
    JOIN permissions p ON p.id=rp.permission_id WHERE ur.user_id='accountant' AND ur.company_id='company-1'
    AND p.code='inventory:write'`).get(),undefined);
  const options=sales.manualInvoiceOptions('accountant','company-1');
  assert.ok(options.warehouses.some(row=>row.id==='warehouse-company1-main'));
  assert.ok(options.variants.some(row=>row.variant_id==='v'));
  assert.throws(()=>sales.manualInvoiceOptions('u1','company-1'),{status:403});
});

test('manual admin invoice rejects a warehouse outside the user cost-center scope before posting',()=>{
  const {store,sales}=fixture();
  const db=store.database;
  db.exec(`INSERT INTO cost_centers(id,company_id,code,name_ar,name_en,center_type) VALUES
    ('manual-scope-allowed','company-1','MS-A','مركز مسموح','Allowed Scope','branch'),
    ('manual-scope-other','company-1','MS-O','مركز آخر','Other Scope','branch');`);
  db.prepare('UPDATE warehouses SET cost_center_id=? WHERE id=?').run('manual-scope-other','warehouse-company1-main');
  db.prepare(`INSERT INTO cost_center_access(user_id,company_id,cost_center_id,granted_by)
    VALUES('accountant','company-1','manual-scope-allowed','accountant')`).run();

  assert.throws(()=>sales.createManualInvoice('accountant','company-1',{
    warehouseId:'warehouse-company1-main',customerId:'customer:user:u1:company-1',paymentMethod:'credit',
    idempotencyKey:'manual-out-of-scope-0001',lines:[{variantId:'v',quantity:1,unitPriceMinor:1000}],
  }),{status:403});
  assert.equal(db.prepare('SELECT count(*) AS n FROM sales_invoices').get().n,0);
  assert.equal(db.prepare("SELECT on_hand FROM inventory_balances WHERE company_id='company-1' AND warehouse_id='warehouse-company1-main' AND variant_id='v'").get().on_hand,10);
});

test('checkout applies an active offer atomically to the invoice and redemption',()=>{
  const {store,service}=fixture();
  const db=store.database;
  const address=createFixtureAddress(service, 'u1',{recipient:'Buyer',phone:'+962700000000',countryCode:'JO',city:'Amman',addressLine:'Test street 123'});
  db.prepare(`INSERT INTO marketplace_offers(id,company_id,offer_type,status,value_bps,scope_json,eligibility_json,funding_party,stackable)
    VALUES('checkout-offer',?,'coupon','active',1000,'{"variantIds":["v"]}','{"couponCode":"SAVE10"}','retailer',0)`).run(COMPANY);
  db.prepare(`INSERT INTO marketplace_commission_rules(id,company_id,commission_type,basis,rate_bps,currency,valid_from,status)
    VALUES('checkout-commission',?,'sale','net_order',1000,'JOD','2026-01-01T00:00:00.000Z','active')`).run(COMPANY);
  addCart(service,'u1',2);
  const order=reviewedFixtureCheckout(service, 'u1',address.id,'order-offer-key-0001',COMPANY,WAREHOUSE,undefined,'SAVE10');
  assert.equal(order.subtotal_minor,2500);
  assert.equal(order.discount_minor,250);
  assert.equal(order.total_minor,2250);
  const invoice=db.prepare('SELECT subtotal_minor,discount_minor,total_minor,gross_subtotal_minor,net_subtotal_minor,tax_total_minor,tax_price_mode FROM sales_invoices WHERE id=?').get(order.sales_invoice_id);
  assert.deepEqual({...invoice},{subtotal_minor:2250,discount_minor:250,total_minor:2250,gross_subtotal_minor:2500,net_subtotal_minor:2250,tax_total_minor:0,tax_price_mode:'exclusive'});
  assert.equal(db.prepare('SELECT sum(line_total_minor) AS gross,sum(net_line_total_minor) AS net FROM sales_invoice_lines WHERE invoice_id=?').get(order.sales_invoice_id).gross,2500);
  assert.equal(db.prepare('SELECT sum(net_line_total_minor) AS net FROM sales_invoice_lines WHERE invoice_id=?').get(order.sales_invoice_id).net,2250);
  assert.equal(db.prepare('SELECT discount_minor FROM sales_invoice_discount_lines WHERE invoice_id=?').get(order.sales_invoice_id).discount_minor,250);
  assert.equal(db.prepare("SELECT status FROM marketplace_offer_redemptions WHERE order_id=?").get(order.id).status,'committed');
  assert.equal(db.prepare('SELECT sum(debit_minor) AS amount FROM journal_lines WHERE journal_entry_id=(SELECT journal_entry_id FROM sales_invoices WHERE id=?)').get(order.sales_invoice_id).amount,3250);
  const commission=db.prepare('SELECT commission_amount_minor,journal_entry_id FROM order_commission_lines WHERE order_id=?').get(order.id);
  assert.equal(commission.commission_amount_minor,225);
  assert.ok(commission.journal_entry_id);
  assert.equal(db.prepare('SELECT sum(debit_minor) AS debit,sum(credit_minor) AS credit FROM journal_lines WHERE journal_entry_id=?').get(commission.journal_entry_id).debit,225);
  assert.equal(reviewedFixtureCheckout(service, 'u1',address.id,'order-offer-key-0001',COMPANY,WAREHOUSE,undefined,'SAVE10').id,order.id);
  assert.equal(db.prepare('SELECT count(*) AS n FROM marketplace_offer_redemptions').get().n,1);
});

test('checkout posts inclusive VAT in net revenue and tax liability without changing the source price',()=>{
  const {store,service,accounting}=fixture();
  const db=store.database;
  grantCompanyRole(db,'accountant','role-admin',COMPANY);
  const today=new Date().toISOString().slice(0,10);
  const tax=new TaxPolicyService(store,accounting);
  const rule=tax.addRule('accountant',COMPANY,{code:'VAT_STD',nameAr:'ضريبة',nameEn:'VAT',taxType:'vat',treatment:'standard',scope:'sales',base:'net',rateBps:500,effectiveFrom:today,outputAccountId:`${COMPANY}:2400`,sourceReference:'Test VAT policy'});
  tax.approveSalesRule('accountant',COMPANY,rule.id,'Approved test rule');
  tax.updateSettings('accountant',COMPANY,{expectedRevision:tax.settings('accountant',COMPANY).revision,enabled:true,displayMode:'summary',priceMode:'inclusive',roundingMode:'half_up',roundingScope:'line',documentScope:{sales:true,purchases:false,payments:false},taxTypes:['vat'],taxTreatments:['standard'],effectiveFrom:today});
  const address=createFixtureAddress(service, 'u1',{recipient:'Buyer',phone:'+962700000000',countryCode:'JO',city:'Amman',addressLine:'Inclusive tax street'});
  addCart(service,'u1',2);
  const order=reviewedFixtureCheckout(service, 'u1',address.id,'order-inclusive-tax-0001',COMPANY,WAREHOUSE);
  const invoice=db.prepare('SELECT total_minor,net_subtotal_minor,tax_total_minor,tax_price_mode FROM sales_invoices WHERE id=?').get(order.sales_invoice_id);
  assert.equal(invoice.total_minor,2500);
  assert.equal(invoice.net_subtotal_minor,2381);
  assert.equal(invoice.tax_total_minor,119);
  assert.equal(invoice.tax_price_mode,'inclusive');
  const line=db.prepare('SELECT quantity,unit_price_minor,line_total_minor,net_line_total_minor,tax_total_minor FROM sales_invoice_lines WHERE invoice_id=? AND variant_id=?').get(order.sales_invoice_id,'v');
  assert.deepEqual({...line},{quantity:2,unit_price_minor:1250,line_total_minor:2500,net_line_total_minor:2381,tax_total_minor:119});
  const journal=db.prepare('SELECT sum(debit_minor) AS debit,sum(credit_minor) AS credit FROM journal_lines WHERE journal_entry_id=(SELECT journal_entry_id FROM sales_invoices WHERE id=?)').get(order.sales_invoice_id);
  assert.equal(journal.debit,journal.credit);
});

test('rolls back order, invoice, ledger and stock on insufficient inventory',()=>{
  const {store,service}=fixture();
  const address=createFixtureAddress(service, 'u1',{recipient:'Buyer',phone:'+962700000000',countryCode:'JO',city:'Amman',addressLine:'Test street 123'});
  addCart(service,'u1',8);
  store.database.prepare("UPDATE inventory_balances SET reserved=3 WHERE company_id=? AND warehouse_id=? AND variant_id='v'").run(COMPANY,WAREHOUSE);
  assert.throws(()=>reviewedFixtureCheckout(service, 'u1',address.id,'order-key-00000002',COMPANY,WAREHOUSE),{status:409});
  assert.equal(store.database.prepare('SELECT count(*) AS n FROM orders').get().n,0);
  assert.equal(store.database.prepare('SELECT count(*) AS n FROM sales_invoices').get().n,0);
  assert.equal(store.database.prepare("SELECT on_hand FROM inventory_balances WHERE company_id=? AND warehouse_id=? AND variant_id='v'").get(COMPANY,WAREHOUSE).on_hand,10);
});

test('cancelling an unpaid order posts a contra entry and restores stock without editing original postings',()=>{
  const {store,service}=fixture();
  const address=createFixtureAddress(service, 'u1',{recipient:'Buyer',phone:'+962700000000',countryCode:'JO',city:'Amman',addressLine:'Test street 123'});
  addCart(service,'u1',2);
  const order=reviewedFixtureCheckout(service, 'u1',address.id,'order-key-00000003',COMPANY,WAREHOUSE);
  service.changeStatus('u2',order.id,'cancelled');
  const db=store.database;
  assert.equal(db.prepare("SELECT on_hand FROM inventory_balances WHERE company_id=? AND warehouse_id=? AND variant_id='v'").get(COMPANY,WAREHOUSE).on_hand,10);
  assert.equal(db.prepare('SELECT count(*) AS n FROM journal_reversals').get().n,1);
  assert.equal(db.prepare("SELECT status FROM sales_invoices WHERE id=?").get(order.sales_invoice_id).status,'cancelled');
  assert.equal(db.prepare("SELECT count(*) AS n FROM journal_entries WHERE status='posted'").get().n,3);
});

test('legacy order without a linked invoice fails closed instead of mutating unscoped legacy inventory',()=>{
  const {store,service}=fixture();
  const address=createFixtureAddress(service, 'u1',{recipient:'Buyer',phone:'+962700000000',countryCode:'JO',city:'Amman',addressLine:'Test street 123'});
  addCart(service,'u1',2);
  const order=reviewedFixtureCheckout(service, 'u1',address.id,'order-key-00000031',COMPANY,WAREHOUSE);
  const db=store.database;
  db.prepare('UPDATE orders SET sales_invoice_id=NULL WHERE id=?').run(order.id);
  const balance=db.prepare("SELECT on_hand,reserved FROM inventory_balances WHERE company_id=? AND warehouse_id=? AND variant_id='v'").get(COMPANY,WAREHOUSE);
  const movementCount=db.prepare('SELECT count(*) AS n FROM inventory_movements').get().n;
  assert.throws(()=>service.changeStatus('u2',order.id,'cancelled'),(error)=>error?.getStatus?.()===409);
  assert.equal(db.prepare('SELECT status FROM orders WHERE id=?').get(order.id).status,'pending');
  assert.deepEqual({...db.prepare("SELECT on_hand,reserved FROM inventory_balances WHERE company_id=? AND warehouse_id=? AND variant_id='v'").get(COMPANY,WAREHOUSE)},
    {...balance});
  assert.equal(db.prepare('SELECT count(*) AS n FROM inventory_movements').get().n,movementCount);
  assert.equal(db.prepare('SELECT count(*) AS n FROM journal_reversals').get().n,0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_log WHERE entity_id=? AND action='order.status_changed'").get(order.id).n,0);
});

test('shipment does not decrement inventory a second time',()=>{
  const {store,service,accounting}=fixture();
  const address=createFixtureAddress(service, 'u1',{recipient:'Buyer',phone:'+962700000000',countryCode:'JO',city:'Amman',addressLine:'Test street 123'});
  addCart(service,'u1',2);
  const order=reviewedFixtureCheckout(service, 'u1',address.id,'order-key-00000004',COMPANY,WAREHOUSE);
  settleOrder(accounting,order,'shipment-paid-test-000001');
  service.changeStatus('u2',order.id,'confirmed');
  service.changeStatus('u2',order.id,'processing');
  service.changeStatus('u2',order.id,'shipped');
  const inTransit=service.orderDetailForManager('u1',order.id).shipment;
  assert.equal(inTransit.status,'in_transit');
  assert.equal(store.database.prepare('SELECT created_by FROM shipments WHERE id=?').get(inTransit.id).created_by,'u2');
  assert.deepEqual(inTransit.events.map((event)=>event.status),['in_transit']);
  service.changeShipmentStatus('u2',order.id,'delivery_failed');
  service.changeShipmentStatus('u2',order.id,'in_transit');
  service.changeStatus('u2',order.id,'delivered');
  const delivered=service.orderDetailForManager('u1',order.id).shipment;
  assert.equal(delivered.status,'delivered');
  assert.deepEqual(delivered.events.map((event)=>event.status),['in_transit','delivery_failed','in_transit','delivered']);
  const audit=store.database.prepare("SELECT actor_user_id,metadata_json FROM audit_log WHERE action='shipment.status_changed' AND entity_id=? ORDER BY rowid")
    .all(delivered.id);
  assert.equal(audit.length,4);
  for(const entry of audit){assert.equal(entry.actor_user_id,'u2');assert.equal(JSON.parse(entry.metadata_json).companyId,COMPANY);}
  const stock=store.database.prepare("SELECT on_hand,reserved FROM inventory_balances WHERE company_id=? AND warehouse_id=? AND variant_id='v'").get(COMPANY,WAREHOUSE);
  assert.equal(stock.on_hand,8); assert.equal(stock.reserved,0);
});

test('shipment is blocked until the linked invoice is fully paid',()=>{
  const {store,service,accounting}=fixture();
  const address=createFixtureAddress(service, 'u1',{recipient:'Buyer',phone:'+962700000000',countryCode:'JO',city:'Amman',addressLine:'Test street 123'});
  addCart(service,'u1',2);
  const order=reviewedFixtureCheckout(service, 'u1',address.id,'order-shipment-gate-0001',COMPANY,WAREHOUSE);
  service.changeStatus('u2',order.id,'confirmed');
  service.changeStatus('u2',order.id,'processing');
  assert.throws(()=>service.changeStatus('u2',order.id,'shipped'),(error)=>error?.getStatus?.()===409);
  assert.equal(store.database.prepare('SELECT status FROM orders WHERE id=?').get(order.id).status,'processing');
  assert.equal(store.database.prepare('SELECT count(*) AS n FROM shipments WHERE order_id=?').get(order.id).n,0);
  assert.equal(service.orderDetailForManager('u1',order.id).shipment,null);
  accounting.recordReceipt('accountant',COMPANY,{invoiceId:order.sales_invoice_id,amountMinor:1000,method:'cash',idempotencyKey:'shipment-partial-paid-0001'});
  assert.throws(()=>service.changeStatus('u2',order.id,'shipped'),(error)=>error?.getStatus?.()===409);
  assert.equal(store.database.prepare('SELECT count(*) AS n FROM shipment_events e JOIN shipments s ON s.id=e.shipment_id WHERE s.order_id=?').get(order.id).n,0);
  accounting.recordReceipt('accountant',COMPANY,{invoiceId:order.sales_invoice_id,amountMinor:1500,method:'cash',idempotencyKey:'shipment-balance-paid-0001'});
  service.changeStatus('u2',order.id,'shipped');
  assert.equal(service.orderDetailForManager('u1',order.id).shipment.status,'in_transit');
});

test('shipment detail and updates conceal orders outside the actor company',()=>{
  const {store,service,accounting}=fixture();
  const address=createFixtureAddress(service, 'u1',{recipient:'Buyer',phone:'+962700000000',countryCode:'JO',city:'Amman',addressLine:'Test street 123'});
  addCart(service,'u1',1);
  const order=reviewedFixtureCheckout(service, 'u1',address.id,'order-key-00000041',COMPANY,WAREHOUSE);
  settleOrder(accounting,order,'shipment-paid-test-000002');
  store.database.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('other-company-manager','other-manager@example.test','hash','Other Manager','active')").run();
  grantCompanyRole(store.database,'other-company-manager','role-order-manager','company-2');
  service.changeStatus('u2',order.id,'confirmed');
  service.changeStatus('u2',order.id,'processing');
  service.changeStatus('u2',order.id,'shipped');
  assert.throws(()=>service.orderDetailForManager('other-company-manager',order.id),(error)=>error?.getStatus?.()===404);
  assert.throws(()=>service.changeShipmentStatus('other-company-manager',order.id,'delivery_failed'),(error)=>error?.getStatus?.()===404);
  assert.throws(()=>store.database.prepare("INSERT INTO shipments(id,company_id,order_id,status,created_by) VALUES('cross-company-shipment','company-2',?,'in_transit','other-company-manager')").run(order.id),/FOREIGN KEY constraint failed/);
  assert.equal(service.orderDetailForManager('u1',order.id).shipment.status,'in_transit');
});

test('legacy shipped orders create a shipment record only on an explicit authorized delivery event',()=>{
  const {store,service,accounting}=fixture();
  const address=createFixtureAddress(service, 'u1',{recipient:'Buyer',phone:'+962700000000',countryCode:'JO',city:'Amman',addressLine:'Test street 123'});
  addCart(service,'u1',2);
  const order=reviewedFixtureCheckout(service, 'u1',address.id,'order-key-00000042',COMPANY,WAREHOUSE);
  settleOrder(accounting,order,'shipment-paid-test-000003');
  const db=store.database;
  db.prepare("UPDATE orders SET status='shipped' WHERE id=?").run(order.id);
  assert.equal(db.prepare('SELECT count(*) AS n FROM shipments WHERE order_id=?').get(order.id).n,0);
  const before=db.prepare("SELECT on_hand,reserved FROM inventory_balances WHERE company_id=? AND warehouse_id=? AND variant_id='v'").get(COMPANY,WAREHOUSE);
  const shipment=service.changeShipmentStatus('u2',order.id,'delivery_failed');
  assert.equal(shipment.status,'delivery_failed');
  assert.deepEqual(shipment.events.map((event)=>event.status),['in_transit','delivery_failed']);
  service.changeShipmentStatus('u2',order.id,'delivery_failed');
  assert.equal(db.prepare('SELECT count(*) AS n FROM shipment_events WHERE shipment_id=?').get(shipment.id).n,2);
  assert.equal(db.prepare('SELECT status FROM orders WHERE id=?').get(order.id).status,'shipped');
  assert.deepEqual({...db.prepare("SELECT on_hand,reserved FROM inventory_balances WHERE company_id=? AND warehouse_id=? AND variant_id='v'").get(COMPANY,WAREHOUSE)},
    {...before});
});

test('sales return is capped by sold quantity, posts a credit note and restores component stock',()=>{
  const {store,service}=fixture();
  const address=createFixtureAddress(service, 'u1',{recipient:'Buyer',phone:'+962700000000',countryCode:'JO',city:'Amman',addressLine:'Test street 123'});
  addCart(service,'u1',2);
  const order=reviewedFixtureCheckout(service, 'u1',address.id,'order-key-00000005',COMPANY,WAREHOUSE);
  const line=store.database.prepare('SELECT id FROM sales_invoice_lines WHERE invoice_id=? AND variant_id=?').get(order.sales_invoice_id, 'v').id;
  const sales=new SalesService(store,new AccountingService(store));
  const key='return-key-0000001';
  const result=sales.returnInvoice('accountant',COMPANY,order.sales_invoice_id,{reason:'Customer returned one unit',lines:[{invoiceLineId:line,quantity:1}],idempotencyKey:key});
  assert.equal(result.amountMinor,1250); assert.equal(result.costMinor,500); assert.equal(result.customerCreditMinor,0);
  assert.equal(sales.returnInvoice('accountant',COMPANY,order.sales_invoice_id,{reason:'Customer returned one unit',lines:[{invoiceLineId:line,quantity:1}],idempotencyKey:key}).id,result.id);
  assert.equal(store.database.prepare("SELECT on_hand FROM inventory_balances WHERE company_id=? AND warehouse_id=? AND variant_id='v'").get(COMPANY,WAREHOUSE).on_hand,9);
  assert.throws(()=>sales.returnInvoice('accountant',COMPANY,order.sales_invoice_id,{reason:'Too many returns',lines:[{invoiceLineId:line,quantity:2}],idempotencyKey:'return-key-0000002'}),{status:409});
  const journal=store.database.prepare('SELECT sum(debit_minor) debit,sum(credit_minor) credit FROM journal_lines WHERE journal_entry_id=?').get(result.journalEntryId);
  assert.equal(journal.debit,journal.credit); assert.equal(journal.debit,1750);
});

test('paid invoice returns become a customer credit liability rather than an unverified cash refund',()=>{
  const {store,service}=fixture();
  const address=createFixtureAddress(service, 'u1',{recipient:'Buyer',phone:'+962700000000',countryCode:'JO',city:'Amman',addressLine:'Test street 123'});
  addCart(service,'u1',2);
  const order=reviewedFixtureCheckout(service, 'u1',address.id,'order-key-00000006',COMPANY,WAREHOUSE);
  const accounting=new AccountingService(store);
  accounting.recordReceipt('accountant',COMPANY,{invoiceId:order.sales_invoice_id,amountMinor:2500,method:'cash',idempotencyKey:'payment-key-0000001'});
  const line=store.database.prepare('SELECT id FROM sales_invoice_lines WHERE invoice_id=? AND variant_id=?').get(order.sales_invoice_id, 'v').id;
  const result=new SalesService(store,accounting).returnInvoice('accountant',COMPANY,order.sales_invoice_id,
    {reason:'Paid item returned',lines:[{invoiceLineId:line,quantity:1}],idempotencyKey:'return-key-0000003'});
  assert.equal(result.customerCreditMinor,1250);
  assert.equal(store.database.prepare(`SELECT count(*) AS n FROM journal_lines l JOIN accounts a ON a.id=l.account_id
    WHERE l.journal_entry_id=? AND a.system_key='customer_credits' AND l.credit_minor=1250`).get(result.journalEntryId).n,1);
});

test('guest checkout uses one pooled customer account and never creates a persistent user',()=>{
  const {store,service}=fixture();
  const session=service.createGuestSession(COMPANY,WAREHOUSE);
  service.setGuestCartItem(session.sessionToken,'v',1);
  const key='guest-order-key-00001';
  const order=service.checkoutGuest(session.sessionToken,key,{recipient:'Visitor',phone:'+962700000000',countryCode:'JO',city:'Amman',addressLine:'Temporary order address'});
  assert.equal(order.total_minor,1250); assert.equal(order.invoice_status,'issued');
  const db=store.database;
  const row=db.prepare('SELECT user_id,customer_id,guest_session_id FROM orders WHERE id=?').get(order.id);
  assert.equal(row.user_id,'guest-user-company1'); assert.equal(row.customer_id,'customer:company-1:guest');
  assert.equal(row.guest_session_id,db.prepare('SELECT id FROM guest_sessions WHERE token_hash=?').get(
    createHash('sha256').update(session.sessionToken).digest('hex')).id);
  assert.equal(db.prepare("SELECT count(*) AS n FROM users WHERE email='visitor@example.test'").get().n,0);
  assert.equal(db.prepare('SELECT on_hand FROM inventory_balances WHERE company_id=? AND warehouse_id=? AND variant_id=\'v\'').get(COMPANY,WAREHOUSE).on_hand,9);
  assert.equal(service.checkoutGuest(session.sessionToken,key,{recipient:'Visitor',phone:'+962700000000',countryCode:'JO',city:'Amman',addressLine:'Temporary order address'}).id,order.id);
  assert.throws(()=>service.guestOrder('wrong-token',order.id),{status:403});
});


test('checkout stores an immutable foreign-currency quote while keeping the invoice in company functional currency',()=>{
  const {store,service}=fixture();
  const db=store.database;
  db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('fx-admin','fx@example.test','hash','FX Admin','active')").run();
  grantCompanyRole(db,'fx-admin','role-admin');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('fx-admin',?)").run(COMPANY);
  const rates=new CurrencyService(store);
  rates.setRate('fx-admin',COMPANY,{currency:'USD',numerator:71,denominator:100,validFrom:'2026-10-01T00:00:00.000Z'});
  const address=createFixtureAddress(service, 'u1',{recipient:'Buyer',phone:'+962700000000',countryCode:'JO',city:'Amman',addressLine:'Test street 123'});
  addCart(service,'u1',2);
  const order=reviewedFixtureCheckout(service, 'u1',address.id,'order-fx-key-000001',COMPANY,WAREHOUSE,'USD');
  assert.equal(order.currency,'JOD');assert.equal(order.total_minor,2500);
  assert.equal(order.quoted_currency,'USD');assert.equal(order.quoted_total_minor,352);
  assert.equal(order.invoice_status,'issued');
  assert.throws(()=>db.prepare("UPDATE order_currency_quotes SET to_amount_minor=1 WHERE order_id=?").run(order.id));
  assert.equal(reviewedFixtureCheckout(service, 'u1',address.id,'order-fx-key-000001',COMPANY,WAREHOUSE,'USD').quoted_total_minor,352);
});

test('foreign-currency receipts convert to company currency before ledger posting and invoice allocation',()=>{
  const {store,service}=fixture();
  const db=store.database;
  db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('fx-admin','fx@example.test','hash','FX Admin','active')").run();
  grantCompanyRole(db,'fx-admin','role-admin');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('fx-admin',?)").run(COMPANY);
  new CurrencyService(store).setRate('fx-admin',COMPANY,{currency:'USD',numerator:71,denominator:100,validFrom:'2026-10-01T00:00:00.000Z'});
  const address=createFixtureAddress(service, 'u1',{recipient:'Buyer',phone:'+962700000000',countryCode:'JO',city:'Amman',addressLine:'Test street 123'});
  addCart(service,'u1',2);
  const order=reviewedFixtureCheckout(service, 'u1',address.id,'order-fx-key-000002',COMPANY,WAREHOUSE);
  const accounting=new AccountingService(store);
  const receipt=accounting.recordReceipt('accountant',COMPANY,{invoiceId:order.sales_invoice_id,amountMinor:100,currency:'USD',method:'cash',idempotencyKey:'payment-fx-key-00001'});
  assert.equal(receipt.currency,'JOD');assert.equal(receipt.amount_minor,710);
  assert.equal(receipt.tender_currency,'USD');assert.equal(receipt.tender_amount_minor,100);
  assert.equal(receipt.conversion_rate_numerator,71);assert.equal(receipt.conversion_rate_denominator,10);
  assert.equal(db.prepare('SELECT paid_minor FROM sales_invoices WHERE id=?').get(order.sales_invoice_id).paid_minor,710);
  const retry=accounting.recordReceipt('accountant',COMPANY,{invoiceId:order.sales_invoice_id,amountMinor:100,currency:'USD',method:'cash',idempotencyKey:'payment-fx-key-00001'});
  assert.equal(retry.id,receipt.id);
  assert.throws(()=>accounting.recordReceipt('accountant',COMPANY,{invoiceId:order.sales_invoice_id,amountMinor:100,currency:'JOD',method:'cash',idempotencyKey:'payment-fx-key-00001'}),{status:409});
});

test('bank-transfer receipts post to the selected bank ledger account and reject inactive destinations',()=>{
  const {store,service}=fixture();
  const db=store.database;
  db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('bank-admin','bank-admin@example.test','hash','Bank Admin','active')").run();
  grantCompanyRole(db,'bank-admin','role-admin');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('bank-admin',?)").run(COMPANY);
  const address=createFixtureAddress(service, 'u1',{recipient:'Buyer',phone:'+962700000000',countryCode:'JO',city:'Amman',addressLine:'Test street 123'});
  addCart(service,'u1',2);
  const order=reviewedFixtureCheckout(service, 'u1',address.id,'order-bank-key-00001',COMPANY,WAREHOUSE);
  const accounting=new AccountingService(store);
  const banks=new BankAccountsService(store,accounting);
  const bank=banks.create('bank-admin',COMPANY,{code:'1110',nameAr:'بنك الاختبار',nameEn:'Test Bank',bankName:'Example Bank',accountLast4:'4821'});
  assert.throws(()=>accounting.recordReceipt('accountant',COMPANY,{invoiceId:order.sales_invoice_id,amountMinor:1000,method:'bank_transfer',idempotencyKey:'bank-pay-missing-01'}),{status:400});
  const input={invoiceId:order.sales_invoice_id,amountMinor:1000,method:'bank_transfer',bankAccountId:bank.id,idempotencyKey:'bank-pay-valid-0001'};
  const receipt=accounting.recordReceipt('accountant',COMPANY,input);
  assert.equal(receipt.bank_account_id,bank.id);
  const deposit=db.prepare('SELECT debit_minor FROM journal_lines WHERE journal_entry_id=? AND account_id=?').get(receipt.journal_entry_id,bank.ledger_account_id);
  assert.equal(deposit.debit_minor,1000);
  assert.equal(accounting.recordReceipt('accountant',COMPANY,input).id,receipt.id);
  banks.setActive('bank-admin',COMPANY,bank.id,false);
  assert.throws(()=>accounting.recordReceipt('accountant',COMPANY,{...input,amountMinor:1500,idempotencyKey:'bank-pay-inactive-01'}),{status:400});
  assert.throws(()=>accounting.recordReceipt('accountant',COMPANY,{...input,method:'cash',idempotencyKey:'bank-pay-cash-0001'}),{status:400});
});

test('open receipt invoice search is bounded and hides invoices outside the user warehouse scope',()=>{
  const {store,service}=fixture();
  const db=store.database;
  db.exec(`INSERT INTO cost_centers(id,company_id,code,name_ar,name_en,center_type)
    VALUES('collection-branch-a','company-1','COL-A','فرع أ','Branch A','branch'),
          ('collection-branch-b','company-1','COL-B','فرع ب','Branch B','branch');
    UPDATE warehouses SET cost_center_id='collection-branch-a' WHERE id='warehouse-company1-main';
    INSERT INTO cost_center_access(user_id,company_id,cost_center_id,granted_by)
      VALUES('accountant','company-1','collection-branch-a','u1');`);
  const address=createFixtureAddress(service, 'u1',{recipient:'Buyer',phone:'+962700000000',countryCode:'JO',city:'Amman',addressLine:'Test street 123'});
  addCart(service,'u1',2);
  const order=reviewedFixtureCheckout(service, 'u1',address.id,'order-collections-key-01',COMPANY,WAREHOUSE);
  const sales=new SalesService(store,new AccountingService(store));
  const listed=sales.openInvoices('accountant',COMPANY,order.invoice_number,100);
  assert.equal(listed.length,1);
  assert.equal(listed[0].outstanding_minor,2500);
  assert.deepEqual(sales.openInvoices('accountant',COMPANY,'%',100),[]);
  db.prepare("UPDATE warehouses SET cost_center_id='collection-branch-b' WHERE id=?").run(WAREHOUSE);
  assert.deepEqual(sales.openInvoices('accountant',COMPANY,'',100),[]);
  assert.throws(()=>sales.openInvoices('u1',COMPANY,'',100),{status:403});
  assert.throws(()=>sales.openInvoices('accountant',COMPANY,'x'.repeat(101),100),{status:400});
});


test('cart and checkout use the active company product price instead of the legacy global price',()=>{
  const {store,service}=fixture();
  const db=store.database;
  db.prepare(`INSERT INTO company_product_prices(company_id,variant_id,currency,amount_minor,valid_from,created_by)
    VALUES(?,?,'JOD',2200,'2026-10-01T00:00:00.000Z','u1')`).run(COMPANY,'v');
  const address=createFixtureAddress(service, 'u1',{recipient:'Buyer',phone:'+962700000000',countryCode:'JO',city:'Amman',addressLine:'Test street 123'});
  const cart=service.setCartItem('u1','v',2,COMPANY,WAREHOUSE);
  assert.equal(cart[0].unit_price_minor,2200);
  const order=reviewedFixtureCheckout(service, 'u1',address.id,'order-company-price-01',COMPANY,WAREHOUSE);
  assert.equal(order.total_minor,4400);
  assert.equal(order.currency,'JOD');
  assert.equal(db.prepare('SELECT unit_price_minor FROM sales_invoice_lines WHERE invoice_id=? AND variant_id=?').get(order.sales_invoice_id, 'v').unit_price_minor,2200);
});
