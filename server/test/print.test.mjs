import assert from 'node:assert/strict';
import { afterEach,test } from 'node:test';
import { DatabaseService } from '../dist/database.service.js';
import { PrintService } from '../dist/accounting/print.service.js';

const stores=[];
afterEach(()=>{while(stores.length)stores.pop().onModuleDestroy();});
test('renders a real Arabic-embedded PDF and UTF-8 thermal receipt',async()=>{
  const store=new DatabaseService(':memory:');stores.push(store);
  const sales={invoice:()=>({invoice:{invoice_number:'SI-TEST-000001',order_number:'AL-TEST-01',issued_at:'2026-10-15T12:00:00Z',
    created_at:'2026-10-15T12:00:00Z',customer_name:'عميل اختبار',currency:'JOD',total_minor:1250,status:'issued',
    address_snapshot:JSON.stringify({city:'عمان',address_line:'شارع الاختبار'})},
    lines:[{sku_snapshot:'SKU-1',description_snapshot:'مصل ترطيب',quantity:1,unit_price_minor:1250,line_total_minor:1250}]})};
  const print=new PrintService(store,sales);
  const pdf=await print.invoicePdf('company-1','fake-invoice');
  assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
  assert.ok(pdf.includes(Buffer.from('/FontFile2')));
  const thermal=print.invoiceThermal('company-1','fake-invoice');
  assert.ok(thermal.toString('utf8').match(/[\u0600-\u06ff\ufb50-\ufdff\ufe70-\ufeff]/));
  assert.equal(thermal[0],0x1b);
});
