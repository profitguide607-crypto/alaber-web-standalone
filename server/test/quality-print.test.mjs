import assert from 'node:assert/strict';
import { test } from 'node:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseService } from '../dist/database.service.js';
import { CurrencyService } from '../dist/accounting/currency.service.js';
import { PrintService } from '../dist/accounting/print.service.js';
import { PurchaseInvoicePrintService } from '../dist/purchasing/purchase-invoice-print.service.js';

test('print amounts follow registered currency precision, including administrator configuration',()=>{
 const store=new DatabaseService(':memory:');
 try {
  const c=new CurrencyService(store);
  assert.equal(c.formatAmount(1250,'JOD'),'1.250 JOD');
  store.database.prepare("UPDATE currencies SET minor_unit=0 WHERE code='YER'").run();
  assert.equal(c.formatAmount(3500,'YER'),'3,500 YER');
  store.database.prepare("UPDATE currencies SET minor_unit=2 WHERE code='YER'").run();
  assert.equal(c.formatAmount(3500,'YER'),'35.00 YER');
  assert.throws(()=>c.formatAmount(1.5,'JOD'));
  assert.throws(()=>c.formatAmount(1250,'ZZZ'));
 } finally {store.onModuleDestroy();}
});

test('existing sales and purchase PDF generators use live company data and registered JOD scale',async()=>{
 const store=new DatabaseService(':memory:');
 try {
  store.database.prepare('UPDATE companies SET name_ar=? WHERE id=?').run('شركة الاختبار للمعاينة','company-1');
  const sales={invoice:()=>({invoice:{invoice_number:'TEST-INV-1',order_number:'TEST-ORD-1',
    issued_at:'2026-10-31T12:00:00Z',customer_name:'عميل اختبار',currency:'JOD',
    subtotal_minor:1250,net_subtotal_minor:1250,tax_total_minor:0,total_minor:1250,status:'issued'},
    lines:[{description_snapshot:'صنف اختبار',quantity:1,unit_price_minor:1250,line_total_minor:1250}],taxes:[]})};
  const purchase={detail:()=>({order_number:'TEST-PO-1',supplier_name:'مورد اختبار',currency:'JOD',status:'approved',subtotal_minor:1250,
    lines:[{variant_id:'TEST-SKU',quantity:1,unit_cost_minor:1250}]})};
  const salesPrinter=new PrintService(store,sales);
  const purchasePrinter=new PurchaseInvoicePrintService(store,purchase);
  const a=await salesPrinter.invoicePdf('company-1','TEST-INV-1');
  const b=await new PurchaseInvoicePrintService(store,purchase).pdf('company-1','TEST-PO-1');
  assert.equal(a.subarray(0,5).toString(),'%PDF-');assert.equal(b.subarray(0,5).toString(),'%PDF-');
  for(const printer of [() => salesPrinter.invoiceThermal('company-1','TEST-INV-1'), () => purchasePrinter.thermal('company-1','TEST-PO-1')]) {
    const thermal=printer().toString('utf8');
    assert.ok(thermal.includes('شركة الاختبار للمعاينة'));
    assert.ok(thermal.includes('1.250 JOD'));
  }
  store.database.prepare('UPDATE companies SET name_ar=? WHERE id=?').run('اسم معدل بعد إصدار المستند','company-1');
  assert.ok(salesPrinter.invoiceThermal('company-1','TEST-INV-1').toString('utf8').includes('اسم معدل بعد إصدار المستند'));
  assert.ok(purchasePrinter.thermal('company-1','TEST-PO-1').toString('utf8').includes('اسم معدل بعد إصدار المستند'));
  assert.throws(()=>salesPrinter.invoiceThermal('missing-company','TEST-INV-1'),/Company not found/);
  assert.throws(()=>purchasePrinter.thermal('missing-company','TEST-PO-1'),/Company not found/);
  const out=process.env.QUALITY_EVIDENCE_DIR;
  if(out){writeFileSync(join(out,'server-sales-sample.pdf'),a);writeFileSync(join(out,'server-purchase-sample.pdf'),b);}
 } finally {store.onModuleDestroy();}
});
