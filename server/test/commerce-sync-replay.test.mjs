import { reviewedFixtureCheckout } from './reviewed-checkout-fixture.mjs';
import { DeliveryCategoriesService } from '../dist/shipping/delivery-categories.service.js';
import { createFixtureAddress } from './canonical-address-fixture.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { grantCompanyRole } from './company-role-fixtures.mjs';
import { DatabaseService } from '../dist/database.service.js';
import { CommerceService } from '../dist/commerce/commerce.service.js';
import { AccountingService } from '../dist/accounting/accounting.service.js';
import { SalesService } from '../dist/accounting/sales.service.js';
import { InventoryService } from '../dist/accounting/inventory.service.js';
import { MarketplaceOfferService } from '../dist/marketplace/marketplace-offer.service.js';
import { MarketplaceCommissionService } from '../dist/marketplace/marketplace-commission.service.js';
import { CommerceSyncApplier } from '../dist/sync/commerce-sync-applier.js';
import { SyncService } from '../dist/sync/sync.service.js';

const stores=[];
const COMPANY='company-1',WAREHOUSE='warehouse-company1-main';
function fixture() {
  const store=new DatabaseService(':memory:'); stores.push(store);
  const db=store.database;
  db.prepare("UPDATE companies SET functional_currency='JOD' WHERE id=?").run(COMPANY);
  for(const [id,email] of [['u1','one@example.test'],['u2','two@example.test']]) {
    db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES(?,?,'hash',?,'active')").run(id,email,id);
    grantCompanyRole(db,id,'role-customer');
  }
  grantCompanyRole(db,'u2','role-order-manager');
  db.exec(`INSERT INTO categories(id,slug,name_ar) VALUES('c','skin','العناية');
    INSERT INTO price_lists(id,code,name,currency,is_default) VALUES('pl','default','Default','JOD',1);
    INSERT INTO products(id,category_id,sku,slug,name_ar,status) VALUES('p','c','SER-1','serum','سيروم','active');
    INSERT INTO product_variants(id,product_id,sku,name) VALUES('v','p','SER-1-30','30 مل');
    INSERT INTO product_prices(price_list_id,variant_id,amount_minor) VALUES('pl','v',1250);`);
  const accounting=new AccountingService(store);
  db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('stock-manager','stock@example.test','hash','Stock Manager','active')").run();
  grantCompanyRole(db,'stock-manager','role-inventory-manager');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('stock-manager',?)").run(COMPANY);
  db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('accountant','acct@example.test','hash','Accountant','active')").run();
  grantCompanyRole(db,'accountant','role-accountant');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('accountant',?)").run(COMPANY);
  new InventoryService(store,accounting).receive('stock-manager',COMPANY,WAREHOUSE,
    {type:'opening',reference:'sync test opening',idempotencyKey:'sync-stock-opening-00001',lines:[{variantId:'v',quantity:10,unitCostMinor:500}]});
  const sales=new SalesService(store,accounting);
  const service=new CommerceService(store,sales,new MarketplaceOfferService(store,accounting),new MarketplaceCommissionService(store,accounting),new DeliveryCategoriesService(store,accounting),accounting);
  return {store,service,accounting};
}
afterEach(()=>{while(stores.length) stores.pop().onModuleDestroy();});
function addCart(service,userId,quantity){return service.setCartItem(userId,'v',quantity,COMPANY,WAREHOUSE);}
function address(service){return createFixtureAddress(service, 'u1',{recipient:'Buyer',phone:'+962700000000',countryCode:'JO',city:'Amman',addressLine:'Sync test street'});}
function pay(accounting,order,key){return accounting.recordReceipt('accountant',COMPANY,{invoiceId:order.sales_invoice_id,amountMinor:order.total_minor,method:'cash',idempotencyKey:key});}

test('offline price mismatch creates no order or invoice and keeps the server cart',()=>{
  const {store,service}=fixture(),db=store.database,addr=address(service);
  addCart(service,'u1',2);
  assert.throws(()=>service.checkout('u1',addr.id,'sync-mismatch-key-0001',COMPANY,WAREHOUSE,undefined,undefined,
    {subtotalMinor:2498,totalMinor:2498,currency:'JOD'}),(e)=>e?.getStatus?.()===409);
  assert.equal(db.prepare('SELECT count(*) n FROM orders').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM sales_invoices').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM cart_items').get().n,1);
});

test('rejecting legacy multi-item checkout preserves the current cart and writes no order',()=>{
  const {store,service}=fixture(),db=store.database,addr=address(service);
  db.prepare("INSERT INTO product_variants(id,product_id,sku,name) VALUES('v2','p','SER-1-60','60 مل')").run();
  db.prepare("INSERT INTO product_prices(price_list_id,variant_id,amount_minor) VALUES('pl','v2',1250)").run();
  addCart(service,'u1',2);
  const applier=new CommerceSyncApplier(store,service);
  assert.throws(()=>applier.apply('u1',{operationId:'offline-two-line-replay-01',entityType:'order',entityId:'local-order-01',operation:'upsert',
    requestHash:'offline-two-line-hash',version:1,payload:{sync_action:'checkout',companyId:COMPANY,warehouseId:WAREHOUSE,addressId:addr.id,
      idempotencyKey:'offline-two-line-checkout-01',items:[{variantId:'v',quantity:1},{variantId:'v2',quantity:1}],
      reviewedPrice:{subtotalMinor:2500,totalMinor:2500,currency:'JOD'}}}),/legacy_checkout_requires_canonical_endpoint_and_review/);
  assert.equal(db.prepare("SELECT quantity FROM cart_items WHERE variant_id='v'").get().quantity,2);
  assert.equal(db.prepare("SELECT count(*) n FROM cart_items WHERE variant_id='v2'").get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM orders').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM sales_invoices').get().n,0);
});

test('matching quote creates exactly one order and invoice on replay',()=>{
  const {store,service}=fixture(),db=store.database,addr=address(service);
  addCart(service,'u1',2);
  const quote={subtotalMinor:2500,totalMinor:2500,currency:'JOD'};
  const first=reviewedFixtureCheckout(service, 'u1',addr.id,'sync-match-key-00001',COMPANY,WAREHOUSE,undefined,undefined,quote);
  const retry=reviewedFixtureCheckout(service, 'u1',addr.id,'sync-match-key-00001',COMPANY,WAREHOUSE,undefined,undefined,quote);
  assert.equal(first.id,retry.id); assert.equal(first.total_minor,2500);
  assert.equal(db.prepare('SELECT count(*) n FROM orders').get().n,1);
  assert.equal(db.prepare('SELECT count(*) n FROM sales_invoices').get().n,1);
});

test('coupon checkout replay is refused rather than silently discounting',()=>{
  const {store,service}=fixture(),applier=new CommerceSyncApplier(store,service);
  assert.throws(()=>applier.apply('u1',{
    operationId:'offline-coupon-replay-01',entityType:'order',entityId:'local-coupon-order',operation:'upsert',requestHash:'coupon-replay',version:1,
    payload:{sync_action:'checkout',companyId:COMPANY,warehouseId:WAREHOUSE,addressId:'address',idempotencyKey:'coupon-replay-key',couponCode:'SAVE10',
      items:[{variantId:'v',quantity:1}],reviewedPrice:{subtotalMinor:1250,totalMinor:1250,currency:'JOD'}},
  }),/legacy_checkout_requires_canonical_endpoint_and_review/);
  assert.equal(store.database.prepare('SELECT count(*) n FROM orders').get().n,0);
  assert.equal(store.database.prepare('SELECT count(*) n FROM sales_invoices').get().n,0);
});

test('typed order and shipment replay enforces permission and paid gate and returns complete snapshots',()=>{
  const {store,service,accounting}=fixture(),db=store.database,addr=address(service);
  addCart(service,'u1',1);
  const order=reviewedFixtureCheckout(service, 'u1',addr.id,'status-replay-order-0001',COMPANY,WAREHOUSE);
  const applier=new CommerceSyncApplier(store,service);
  const replay=(userId,operationId,action,payload)=>applier.apply(userId,{operationId,entityType:'order',entityId:order.id,
    operation:'update',payload,requestHash:`hash-${operationId}`,version:1});
  assert.throws(()=>replay('u1','status-denied-01','order_status',{sync_action:'order_status',status:'confirmed'}),e=>e?.getStatus?.()===404);
  replay('u2','status-confirmed-01','order_status',{sync_action:'order_status',orderId:order.id,status:'confirmed'});
  replay('u2','status-processing-01','order_status',{sync_action:'order_status',orderId:order.id,status:'processing'});
  assert.throws(()=>replay('u2','status-shipped-denied','order_status',{sync_action:'order_status',orderId:order.id,status:'shipped'}),e=>e?.getStatus?.()===409);
  pay(accounting,order,'status-paid-key-0001');
  const shipped=replay('u2','status-shipped-01','order_status',{sync_action:'order_status',orderId:order.id,status:'shipped'});
  assert.equal(shipped.status,'shipped'); assert.deepEqual(shipped.items.map(i=>[i.sku_snapshot,i.quantity,i.line_total_minor]).sort(),[['SER-1-30',1,1250],['fixture-service-company-1',1,0]]); assert.deepEqual(shipped.items,order.items); assert.ok(shipped.sales_invoice_id);
  const failed=replay('u2','shipment-failed-01','shipment_status',{sync_action:'shipment_status',orderId:order.id,shipment_status:'delivery_failed'});
  assert.equal(failed.status,'shipped'); assert.equal(failed.shipment.status,'delivery_failed');
  const duplicate=replay('u2','shipment-failed-02','shipment_status',{sync_action:'shipment_status',orderId:order.id,shipment_status:'delivery_failed'});
  assert.deepEqual(duplicate.items,shipped.items); assert.equal(duplicate.shipment.status,'delivery_failed');
  assert.equal(db.prepare('SELECT count(*) n FROM orders').get().n,1);
  assert.equal(db.prepare('SELECT count(*) n FROM sales_invoices').get().n,1);
});

test('legacy order events are rejected and do not mutate existing orders',()=>{
  const {store,service}=fixture(),db=store.database,addr=address(service);
  addCart(service,'u1',1);
  const order=reviewedFixtureCheckout(service, 'u1',addr.id,'legacy-replay-order-0001',COMPANY,WAREHOUSE);
  const applier=new CommerceSyncApplier(store,service);
  assert.throws(()=>applier.apply('u2',{operationId:'legacy-status-event-001',entityType:'order',entityId:order.id,operation:'upsert',
    payload:{...order,status:'cancelled'},requestHash:'legacy-status',version:1}),e=>e?.getStatus?.()===400 && e.message==='legacy_checkout_requires_canonical_endpoint_and_review');
  assert.equal(service.orderDetail('u1',order.id).status,'pending');
  assert.equal(db.prepare('SELECT count(*) n FROM orders').get().n,1);
});

test('order pull event persists complete canonical output, not the sparse operation payload',async()=>{
  const {store}=fixture(),db=store.database;
  db.prepare("INSERT INTO program_coordinators(program_id,main_device_id,company_id) VALUES('sync-order-test','sync-order-device',?)").run(COMPANY);
  db.prepare(`INSERT INTO program_devices(program_id,device_id,role,main_device_id,company_id,registered_by)
    VALUES('sync-order-test','sync-order-device','main_server','sync-order-device',?,'u2')`).run(COMPANY);
  const snapshot={id:'order-canonical',status:'confirmed',total_minor:2500,items:[{name_snapshot:'Serum',quantity:2}],shipment:{status:'in_transit'}};
  const sync=new SyncService(store,{canApplyAtomically:()=>true,apply:()=>snapshot});
  await sync.push('u2','sync-order-device',[{operationId:'canonical-order-event-01',entityType:'order',entityId:'scoped-order-1',
    operation:'update',version:1,requestHash:'canonical-event-hash',payload:{companyId:COMPANY,sync_action:'order_status',status:'confirmed'}}]);
  const event=db.prepare("SELECT payload_json FROM sync_events WHERE entity_type='order' AND entity_id='scoped-order-1'").get();
  assert.deepEqual(JSON.parse(event.payload_json),snapshot);
});

test('order status replay rolls back status and acknowledgement if event persistence fails, then retries',async()=>{
  const {store,service,accounting}=fixture(),db=store.database,addr=address(service);
  addCart(service,'u1',1);
  const order=reviewedFixtureCheckout(service, 'u1',addr.id,'sync-retry-status-checkout-01',COMPANY,WAREHOUSE);
  pay(accounting,order,'sync-retry-status-payment-01');
  db.prepare("INSERT INTO program_coordinators(program_id,main_device_id,company_id) VALUES('sync-retry-status','sync-retry-device',?)").run(COMPANY);
  db.prepare(`INSERT INTO program_devices(program_id,device_id,role,main_device_id,company_id,registered_by)
    VALUES('sync-retry-status','sync-retry-device','main_server','sync-retry-device',?,'u2')`).run(COMPANY);
  const applier=new CommerceSyncApplier(store,service);
  const sync=new SyncService(store,{canApplyAtomically:()=>true,apply:(userId,operation)=>applier.apply(userId,operation)});
  const operation={operationId:'sync-order-status-retry-01',entityType:'order',entityId:order.id,operation:'update',version:1,
    requestHash:'sync-order-status-retry-hash',payload:{companyId:COMPANY,sync_action:'order_status',status:'confirmed'}};
  db.exec(`CREATE TRIGGER fail_sync_event_insert BEFORE INSERT ON sync_events WHEN NEW.entity_type='order' AND NEW.entity_id='${order.id}'
    BEGIN SELECT RAISE(ABORT,'forced sync event failure'); END`);
  await assert.rejects(sync.push('u2','sync-retry-device',[operation]),/forced sync event failure/);
  assert.equal(db.prepare('SELECT status FROM orders WHERE id=?').get(order.id).status,'pending');
  assert.equal(db.prepare("SELECT 1 FROM idempotency_records WHERE scope='sync-order-status:u2' AND idempotency_key=?")
    .get(operation.operationId),undefined);
  db.exec('DROP TRIGGER fail_sync_event_insert');
  const replay=await sync.push('u2','sync-retry-device',[operation]);
  assert.equal(replay.accepted.length,1);
  assert.equal(replay.accepted[0].status,'accepted');
  assert.equal(replay.accepted[0].result.status,'confirmed');
  assert.equal(db.prepare('SELECT count(*) n FROM sync_events WHERE entity_type=\'order\' AND entity_id=?').get(order.id).n,1);
});
