import assert from 'node:assert/strict';
import { grantCompanyRole } from './company-role-fixtures.mjs';
import { afterEach, test } from 'node:test';
import { AccountingService } from '../dist/accounting/accounting.service.js';
import { InventoryService } from '../dist/accounting/inventory.service.js';
import { DatabaseService } from '../dist/database.service.js';
import { PurchaseOrderService } from '../dist/purchasing/purchase-order.service.js';

const stores=[];
function fixture(){
  const store=new DatabaseService(':memory:'); stores.push(store); const db=store.database;
  db.prepare("UPDATE companies SET functional_currency='JOD' WHERE id='company-1'").run();
  db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('buyer-admin','buyer@example.test','hash','Buyer Admin','active')").run();
  grantCompanyRole(db,'buyer-admin','role-admin');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('buyer-admin','company-1')").run();
  db.prepare("INSERT INTO marketplace_partners(id,company_id,display_name,partner_type,approval_status) VALUES('supplier-1','company-1','Supplier One','supplier','approved')").run();
  db.exec(`INSERT INTO categories(id,slug,name_ar) VALUES('purchase-cat','purchase','مشتريات');
    INSERT INTO products(id,category_id,sku,slug,name_ar,status) VALUES('purchase-product','purchase-cat','P-1','purchase-product','مادة شراء','active');
    INSERT INTO product_variants(id,product_id,sku,name,item_kind) VALUES('purchase-variant','purchase-product','P-1-A','النسخة','stock');`);
  const accounting=new AccountingService(store); const inventory=new InventoryService(store,accounting);
  return {store,db,purchases:new PurchaseOrderService(store,accounting,inventory)};
}
afterEach(()=>{while(stores.length) stores.pop().onModuleDestroy();});

test('creates, approves, orders and receives a purchase order with lot expiry',()=>{
  const {db,purchases}=fixture();
  const order=purchases.create('buyer-admin','company-1',{supplierPartnerId:'supplier-1',currency:'JOD',idempotencyKey:'purchase-key-0001',lines:[{variantId:'purchase-variant',quantity:3,unitCostMinor:400,lotPolicy:'required'}]});
  assert.equal(order.status,'draft'); assert.equal(order.subtotal_minor,1200);
  assert.equal(purchases.submit('buyer-admin','company-1',order.id).status,'pending_approval');
  assert.equal(purchases.approve('buyer-admin','company-1',order.id).status,'approved');
  assert.equal(purchases.markOrdered('buyer-admin','company-1',order.id).status,'ordered');
  const received=purchases.receive('buyer-admin','company-1',order.id,{warehouseId:'warehouse-company1-main',reference:'SUP-1',idempotencyKey:'receipt-key-0001',lines:[{variantId:'purchase-variant',quantity:3,unitCostMinor:450,lotNumber:'LOT-1',expiresAt:'2027-01-01T00:00:00.000Z'}]});
  assert.equal(received.purchaseOrder.status,'received');
  assert.equal(db.prepare('SELECT quantity,expires_at FROM marketplace_lots WHERE lot_number=?').get('LOT-1').quantity,3);
  assert.equal(db.prepare("SELECT receipt_type,purchase_order_id FROM inventory_receipts WHERE purchase_order_id=?").get(order.id).receipt_type,'purchase');
  assert.equal(db.prepare("SELECT on_hand FROM inventory_balances WHERE warehouse_id=? AND variant_id=?").get('warehouse-company1-main','purchase-variant').on_hand,3);
  assert.equal(received.purchaseOrder.receipts[0].price_variance_minor,150);
  assert.equal(received.purchaseOrder.receipts[0].quantity_variance,0);
  const retry=purchases.receive('buyer-admin','company-1',order.id,{warehouseId:'warehouse-company1-main',reference:'SUP-1',idempotencyKey:'receipt-key-0001',lines:[{variantId:'purchase-variant',quantity:3,unitCostMinor:450,lotNumber:'LOT-1',expiresAt:'2027-01-01T00:00:00.000Z'}]});
  assert.equal(retry.receipt.id,received.receipt.id);
  assert.equal(db.prepare('SELECT count(*) AS n FROM inventory_receipts WHERE purchase_order_id=?').get(order.id).n,1);
  const returned=purchases.returnGoods('buyer-admin','company-1',order.id,{warehouseId:'warehouse-company1-main',reference:'RET-1',idempotencyKey:'return-key-00001',lines:[{variantId:'purchase-variant',quantity:1}]});
  assert.equal(returned.totalMinor,450);
  assert.equal(db.prepare('SELECT on_hand FROM inventory_balances WHERE warehouse_id=? AND variant_id=?').get('warehouse-company1-main','purchase-variant').on_hand,2);
  assert.equal(db.prepare('SELECT receipt_type FROM inventory_receipts WHERE id=?').get(db.prepare('SELECT inventory_receipt_id FROM purchase_returns WHERE id=?').get(returned.id).inventory_receipt_id).receipt_type,'adjustment');
  assert.equal(purchases.returnGoods('buyer-admin','company-1',order.id,{warehouseId:'warehouse-company1-main',reference:'RET-1',idempotencyKey:'return-key-00001',lines:[{variantId:'purchase-variant',quantity:1}]}).id,returned.id);
  assert.throws(()=>purchases.returnGoods('buyer-admin','company-1',order.id,{warehouseId:'warehouse-company1-main',reference:'RET-2',idempotencyKey:'return-key-0002',lines:[{variantId:'purchase-variant',quantity:3}]}));
  const partial=purchases.paySupplier('buyer-admin','company-1',order.id,{reference:'PAY-1',paymentAccountId:'company-1:1100',amountMinor:400,idempotencyKey:'supplier-pay-key-0001'});
  assert.equal(partial.amount_minor,400);
  assert.equal(db.prepare('SELECT COALESCE(sum(amount_minor),0) AS n FROM supplier_payment_allocations WHERE purchase_order_id=?').get(order.id).n,400);
  assert.equal(purchases.paySupplier('buyer-admin','company-1',order.id,{reference:'PAY-1',paymentAccountId:'company-1:1100',amountMinor:400,idempotencyKey:'supplier-pay-key-0001'}).id,partial.id);
  assert.throws(()=>purchases.paySupplier('buyer-admin','company-1',order.id,{reference:'PAY-1',paymentAccountId:'company-1:1100',amountMinor:401,idempotencyKey:'supplier-pay-key-0001'}),error=>error?.getStatus?.()===409);
  assert.throws(()=>purchases.paySupplier('buyer-admin','company-1',order.id,{reference:'PAY-CHANGED',paymentAccountId:'company-1:1100',amountMinor:400,idempotencyKey:'supplier-pay-key-0001'}),error=>error?.getStatus?.()===409);
  assert.throws(()=>purchases.paySupplier('buyer-admin','company-1',order.id,{reference:'PAY-1',paymentAccountId:'company-1:1200',amountMinor:400,idempotencyKey:'supplier-pay-key-0001'}),error=>error?.getStatus?.()===409);
  assert.throws(()=>purchases.paySupplier('buyer-admin','company-1','different-order',{reference:'PAY-1',paymentAccountId:'company-1:1100',amountMinor:400,idempotencyKey:'supplier-pay-key-0001'}),error=>error?.getStatus?.()===409);
  const final=purchases.paySupplier('buyer-admin','company-1',order.id,{reference:'PAY-2',paymentAccountId:'company-1:1100',amountMinor:500,idempotencyKey:'supplier-pay-key-0002'});
  assert.equal(final.amount_minor,500);
  assert.equal(db.prepare('SELECT COALESCE(sum(amount_minor),0) AS n FROM supplier_payment_allocations WHERE purchase_order_id=?').get(order.id).n,900);
  assert.throws(()=>purchases.paySupplier('buyer-admin','company-1',order.id,{reference:'PAY-3',paymentAccountId:'company-1:1100',amountMinor:1,idempotencyKey:'supplier-pay-key-0003'}));
});

test('supplier payment due follows the posted payable amount including receipt tax and still blocks overpayment',()=>{
  const {db,purchases}=fixture();
  const today=new Date().toISOString().slice(0,10);
  const policy={enabled:1,display_mode:'summary',price_mode:'exclusive',rounding_mode:'half_up',rounding_scope:'line',document_scope_json:'{"purchases":true}',tax_types_json:'["vat"]',tax_treatments_json:'["standard"]',jurisdiction_code:null,account_mapping_json:'{}',revision:2};
  db.prepare(`UPDATE tax_settings SET enabled=?,display_mode=?,price_mode=?,rounding_mode=?,rounding_scope=?,document_scope_json=?,tax_types_json=?,tax_treatments_json=?,effective_from=?,revision=? WHERE company_id='company-1'`).run(policy.enabled,policy.display_mode,policy.price_mode,policy.rounding_mode,policy.rounding_scope,policy.document_scope_json,policy.tax_types_json,policy.tax_treatments_json,today,policy.revision);
  db.prepare(`INSERT INTO tax_settings_versions(id,company_id,enabled,display_mode,price_mode,rounding_mode,rounding_scope,document_scope_json,tax_types_json,tax_treatments_json,jurisdiction_code,account_mapping_json,effective_from,revision)
    VALUES('purchase-tax-version','company-1',?,?,?,?,?,?,?,?,?,?,?,?)`).run(policy.enabled,policy.display_mode,policy.price_mode,policy.rounding_mode,policy.rounding_scope,policy.document_scope_json,policy.tax_types_json,policy.tax_treatments_json,policy.jurisdiction_code,policy.account_mapping_json,today,policy.revision);
  db.prepare(`INSERT INTO tax_rules(id,company_id,code,name_ar,name_en,tax_type,treatment,scope,rate_bps,base,effective_from,input_account_id,approval_status)
    VALUES('purchase-vat','company-1','PURCHASE_VAT','ضريبة مشتريات','Purchase VAT','vat','standard','purchases',1000,'net',?,'company-1:1400','approved')`).run(today);
  const order=purchases.create('buyer-admin','company-1',{supplierPartnerId:'supplier-1',currency:'JOD',idempotencyKey:'tax-posted-order-0001',lines:[{variantId:'purchase-variant',quantity:2,unitCostMinor:500}]});
  purchases.submit('buyer-admin','company-1',order.id); purchases.approve('buyer-admin','company-1',order.id); purchases.markOrdered('buyer-admin','company-1',order.id);
  const received=purchases.receive('buyer-admin','company-1',order.id,{warehouseId:'warehouse-company1-main',reference:'TAX-REC',idempotencyKey:'tax-posted-receipt-0001',lines:[{variantId:'purchase-variant',quantity:2,unitCostMinor:500}]});
  assert.equal(received.receipt.netMinor,1000); assert.equal(received.receipt.taxMinor,100); assert.equal(received.receipt.totalMinor,1100);
  const payment=purchases.paySupplier('buyer-admin','company-1',order.id,{reference:'TAX-PAY',paymentAccountId:'company-1:1100',amountMinor:1100,idempotencyKey:'tax-posted-payment-0001'});
  assert.equal(payment.amount_minor,1100);
  assert.throws(()=>purchases.paySupplier('buyer-admin','company-1',order.id,{reference:'TAX-OVER',paymentAccountId:'company-1:1100',amountMinor:1,idempotencyKey:'tax-posted-payment-0002'}),error=>error?.getStatus?.()===409);
});

test('approver-only can review a purchase order within the granted company',()=>{
  const {db,purchases}=fixture();
  const reviewerId='purchase-reviewer';
  db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES(?,?,'hash','Purchase Reviewer','active')")
    .run(reviewerId,'reviewer@example.test');
  db.prepare("INSERT INTO roles(id,code,name,is_system) VALUES('role-purchase-reviewer','purchase_reviewer','Purchase Reviewer',0)").run();
  db.prepare(`INSERT INTO role_permissions(role_id,permission_id)
    SELECT 'role-purchase-reviewer',id FROM permissions WHERE code='marketplace:approve'`).run();
  grantCompanyRole(db,reviewerId,'role-purchase-reviewer');

  const order=purchases.create('buyer-admin','company-1',{supplierPartnerId:'supplier-1',currency:'JOD',idempotencyKey:'reviewer-order-0001',lines:[{variantId:'purchase-variant',quantity:1,unitCostMinor:500}]});
  purchases.submit('buyer-admin','company-1',order.id);
  const draft=purchases.create('buyer-admin','company-1',{supplierPartnerId:'supplier-1',currency:'JOD',idempotencyKey:'reviewer-draft-0001',lines:[{variantId:'purchase-variant',quantity:1,unitCostMinor:500}]});
  assert.equal(purchases.list(reviewerId,'company-1',{}).length,1);
  assert.equal(purchases.detailForUser(reviewerId,'company-1',order.id).status,'pending_approval');
  assert.throws(()=>purchases.detailForUser(reviewerId,'company-1',draft.id));
  assert.throws(()=>purchases.create(reviewerId,'company-1',{supplierPartnerId:'supplier-1',currency:'JOD',idempotencyKey:'reviewer-create-0001',lines:[{variantId:'purchase-variant',quantity:1,unitCostMinor:500}]}));
  const otherCompany=db.prepare('SELECT id FROM companies WHERE id<>? AND is_active=1 LIMIT 1').get('company-1');
  assert.ok(otherCompany);
  assert.throws(()=>purchases.list(reviewerId,otherCompany.id,{}));
  assert.equal(purchases.approve(reviewerId,'company-1',order.id).status,'approved');
});

test('supplier statement totals receipts, returns and payments and flags ledger differences',()=>{
  const {db,purchases}=fixture();
  const order=purchases.create('buyer-admin','company-1',{supplierPartnerId:'supplier-1',currency:'JOD',idempotencyKey:'statement-order-0001',lines:[{variantId:'purchase-variant',quantity:2,unitCostMinor:500}]});
  purchases.submit('buyer-admin','company-1',order.id); purchases.approve('buyer-admin','company-1',order.id); purchases.markOrdered('buyer-admin','company-1',order.id);
  purchases.receive('buyer-admin','company-1',order.id,{warehouseId:'warehouse-company1-main',reference:'ST-REC',idempotencyKey:'statement-receipt-0001',lines:[{variantId:'purchase-variant',quantity:2,unitCostMinor:500}]});
  purchases.returnGoods('buyer-admin','company-1',order.id,{warehouseId:'warehouse-company1-main',reference:'ST-RET',idempotencyKey:'statement-return-0001',lines:[{variantId:'purchase-variant',quantity:1}]});
  purchases.paySupplier('buyer-admin','company-1',order.id,{reference:'ST-PAY',paymentAccountId:'company-1:1100',amountMinor:300,idempotencyKey:'statement-payment-0001'});
  const statement=purchases.supplierStatement('buyer-admin','company-1','supplier-1',{from:'2026-01-01',to:'2099-12-31'});
  assert.equal(statement.totals.receiptsMinor,1000); assert.equal(statement.totals.returnsMinor,500); assert.equal(statement.totals.paymentsMinor,300);
  assert.equal(statement.currentBalanceMinor,200); assert.equal(statement.ledgerBalanceMinor,200); assert.equal(statement.differences.length,0); assert.equal(statement.reconciled,true);
});
