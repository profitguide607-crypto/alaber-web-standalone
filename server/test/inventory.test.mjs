import assert from 'node:assert/strict';
import { grantCompanyRole } from './company-role-fixtures.mjs';
import { afterEach,test } from 'node:test';
import { DatabaseService } from '../dist/database.service.js';
import { AccountingService } from '../dist/accounting/accounting.service.js';
import { InventoryService } from '../dist/accounting/inventory.service.js';

const stores=[];
function fixture(){
  const store=new DatabaseService(':memory:');stores.push(store);const db=store.database;
  db.prepare(`INSERT INTO users(id,email,password_hash,display_name,status) VALUES('manager','mgr@example.test','hash','Manager','active')`).run();
  grantCompanyRole(db,'manager','role-inventory-manager');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('manager','company-1')").run();
  db.prepare(`INSERT INTO users(id,email,password_hash,display_name,status) VALUES('admin','admin@example.test','hash','Admin','active')`).run();
  grantCompanyRole(db,'admin','role-admin');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('admin','company-1')").run();
  db.prepare("UPDATE companies SET functional_currency='JOD'").run();
  db.exec(`INSERT INTO categories(id,slug,name_ar) VALUES('cat','care','عناية');
    INSERT INTO products(id,category_id,sku,slug,name_ar,status) VALUES('p','cat','P-1','product','منتج','active');
    INSERT INTO product_variants(id,product_id,sku,name) VALUES('v','p','P-1-1','واحد');`);
  const accounting=new AccountingService(store);
  return {store,service:new InventoryService(store,accounting)};
}
afterEach(()=>{while(stores.length)stores.pop().onModuleDestroy();});
const C='company-1',W='warehouse-company1-main';

test('posts opening stock and purchase receipts, applies weighted cost, and replays idempotently',()=>{
  const {store,service}=fixture();
  const opening=service.receive('manager',C,W,{type:'opening',reference:'opening count 2026-10',idempotencyKey:'stock-opening-00001',
    lines:[{variantId:'v',quantity:10,unitCostMinor:250}]});
  assert.equal(opening.totalMinor,2500);
  assert.throws(()=>store.database.prepare('UPDATE inventory_balances SET on_hand=999 WHERE company_id=? AND warehouse_id=? AND variant_id=?').run(C,W,'v'));
  const duplicate=service.receive('manager',C,W,{type:'opening',reference:'opening count 2026-10',idempotencyKey:'stock-opening-00001',
    lines:[{variantId:'v',quantity:10,unitCostMinor:250}]});
  assert.equal(duplicate.id,opening.id);
  assert.throws(()=>service.receive('manager',C,W,{type:'opening',reference:'changed',idempotencyKey:'stock-opening-00001',
    lines:[{variantId:'v',quantity:9,unitCostMinor:250}]}),{status:409});
  service.receive('manager',C,W,{type:'purchase',reference:'supplier-delivery-77',idempotencyKey:'stock-purchase-00001',
    lines:[{variantId:'v',quantity:5,unitCostMinor:350}]});
  const balance=store.database.prepare('SELECT on_hand,average_cost_minor FROM inventory_balances WHERE company_id=? AND warehouse_id=? AND variant_id=?').get(C,W,'v');
  assert.deepEqual({...balance},{on_hand:15,average_cost_minor:283});
  const journal=store.database.prepare(`SELECT sum(l.debit_minor) debit,sum(l.credit_minor) credit FROM inventory_receipts r
    JOIN journal_lines l ON l.journal_entry_id=r.journal_entry_id`).get();
  assert.equal(journal.debit,journal.credit);
  assert.throws(()=>store.database.prepare("UPDATE inventory_movements SET quantity_delta=1").run());
});

test('adjustments use weighted cost and cannot issue below available stock',()=>{
  const {store,service}=fixture();
  service.receive('manager',C,W,{type:'opening',reference:'opening count',idempotencyKey:'stock-opening-00002',lines:[{variantId:'v',quantity:4,unitCostMinor:100}]});
  const result=service.adjust('manager',C,W,{direction:'decrease',reference:'damage',variantId:'v',quantity:2,idempotencyKey:'stock-adjustment-00001'});
  assert.equal(result.totalMinor,200);
  const balance=store.database.prepare('SELECT on_hand,average_cost_minor FROM inventory_balances WHERE company_id=? AND warehouse_id=? AND variant_id=?').get(C,W,'v');
  assert.deepEqual({...balance},{on_hand:2,average_cost_minor:100});
  assert.throws(()=>service.adjust('manager',C,W,{direction:'decrease',reference:'over-issue',variantId:'v',quantity:3,idempotencyKey:'stock-adjustment-00002'}),{status:409});
});

test('warehouse creation allocates its own posting account and can be hidden from storefronts',()=>{
  const {store,service}=fixture();
  const warehouse=service.createWarehouse('admin',C,{code:'AMM-2',nameAr:'مستودع عمّان الثاني',nameEn:'Amman warehouse 2',storefrontEnabled:false});
  const account=store.database.prepare('SELECT company_id,code,parent_account_id,system_key FROM accounts WHERE id=?').get(warehouse.inventoryAccountId);
  assert.equal(account.company_id,C);assert.equal(account.parent_account_id,`${C}:1300`);assert.equal(account.system_key,`warehouse:${warehouse.id}`);
  assert.equal(service.storefrontWarehouses(C).some((row)=>row.id===warehouse.id),false);
  assert.throws(()=>service.createWarehouse('admin',C,{code:'AMM-2',nameAr:'مكرر',nameEn:'duplicate',storefrontEnabled:true}),{status:409});
});
