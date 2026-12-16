import { invoiceRevenueLines } from './delivery-invoice';
import { ConflictException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AccountingService, JournalLineInput } from './accounting.service';

export function receiptPolicy(db:DatabaseSync,orderId:string) {
  return db.prepare('SELECT order_id,company_id,recognized_at FROM order_recognition_policies WHERE order_id=?')
    .get(orderId) as {order_id:string;company_id:string;recognized_at:string|null}|undefined;
}
export function receiptAccount(db:DatabaseSync,company:string,key:'customer_advances'|'inventory_transit') {
  const old=db.prepare('SELECT id,account_type,is_posting,is_active FROM accounts WHERE company_id=? AND system_key=?')
    .get(company,key) as {id:string;account_type:string;is_posting:number;is_active:number}|undefined;
  const type=key==='customer_advances'?'liability':'asset';
  if(old) {
    if(old.account_type!==type||!old.is_active||!old.is_posting) throw new ConflictException('Receipt account requires configuration');
    return old.id;
  }
  const parent=db.prepare('SELECT id FROM accounts WHERE company_id=? AND account_type=? AND is_posting=0 AND is_active=1 ORDER BY parent_account_id IS NOT NULL,code LIMIT 1')
    .get(company,type) as {id:string}|undefined;
  if(!parent) throw new ConflictException('Receipt control account requires configuration');
  const id=randomUUID();
  db.prepare(`INSERT INTO accounts(id,company_id,code,name_ar,name_en,account_type,normal_balance,parent_account_id,system_key,is_posting)
    VALUES(?,?,?,?,?,?,?,?,?,1)`).run(id,company,`RC-${key}`,
      key==='customer_advances'?'دفعات العملاء المقدمة':'مخزون لدى التوصيل',key,type,
      type==='asset'?'debit':'credit',parent.id,key);
  return id;
}
export function deferInvoiceLines(db:DatabaseSync,company:string,orderId:string,
  lines:JournalLineInput[],cost:number,inventory:string,costCenterId?:string) {
  if(!receiptPolicy(db,orderId)) return lines;
  if(cost===0) return [];
  return [{accountId:receiptAccount(db,company,'inventory_transit'),debitMinor:cost,costCenterId},
    {accountId:inventory,creditMinor:cost,costCenterId}];
}
export function recognizeReceipt(db:DatabaseSync,accounting:AccountingService,orderId:string,actor:string|null) {
  const policy=receiptPolicy(db,orderId);
  if(!policy||policy.recognized_at) return;
  const invoice=db.prepare(`SELECT i.*,c.receivable_account_id,w.cost_center_id FROM sales_invoices i
    JOIN customers c ON c.id=i.customer_id AND c.company_id=i.company_id
    JOIN warehouses w ON w.id=i.warehouse_id AND w.company_id=i.company_id WHERE i.order_id=? AND i.company_id=?`)
    .get(orderId,policy.company_id) as {id:string;currency:string;total_minor:number;paid_minor:number;net_subtotal_minor:number;receivable_account_id:string;cost_center_id:string|null}|undefined;
  if(!invoice) throw new ConflictException('Issued invoice required for receipt');
  const cc=invoice.cost_center_id??undefined;
  const lines:JournalLineInput[]=[{accountId:invoice.receivable_account_id,debitMinor:invoice.total_minor,costCenterId:cc}];
  lines.push(...invoiceRevenueLines(db,accounting,policy.company_id,orderId,invoice.id,invoice.net_subtotal_minor,cc));
  const taxes=db.prepare('SELECT account_id,sum(tax_amount_minor) AS amount FROM sales_invoice_tax_lines WHERE invoice_id=? GROUP BY account_id')
    .all(invoice.id) as {account_id:string;amount:number}[];
  for(const tax of taxes) if(tax.amount>0) lines.push({accountId:tax.account_id,creditMinor:tax.amount,costCenterId:cc});
  const cost=(db.prepare(`SELECT COALESCE(sum(s.total_cost_minor),0) AS amount FROM sales_invoice_stock_lines s
    JOIN sales_invoice_lines l ON l.id=s.invoice_line_id WHERE l.invoice_id=?`).get(invoice.id) as {amount:number}).amount;
  if(cost>0) lines.push({accountId:accounting.accountId(policy.company_id,'cogs'),debitMinor:cost,costCenterId:cc},
    {accountId:receiptAccount(db,policy.company_id,'inventory_transit'),creditMinor:cost,costCenterId:cc});
  if(invoice.paid_minor>0) lines.push({accountId:receiptAccount(db,policy.company_id,'customer_advances'),debitMinor:invoice.paid_minor,costCenterId:cc},
    {accountId:invoice.receivable_account_id,creditMinor:invoice.paid_minor,costCenterId:cc});
  const journal=accounting.postEntryInTransaction(policy.company_id,actor,{currency:invoice.currency,
    description:'إثبات البيع والتكلفة عند استلام العميل',lines},{type:'customer_receipt',id:orderId});
  db.prepare("UPDATE order_recognition_policies SET recognized_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),recognition_journal_id=? WHERE order_id=?")
    .run(journal.id,orderId);
}
