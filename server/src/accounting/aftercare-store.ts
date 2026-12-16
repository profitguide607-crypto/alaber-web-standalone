import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AccountingService } from './accounting.service';

export type AftercareInvoice={id:string;order_id:string;company_id:string;warehouse_id:string;customer_id:string;currency:string;paid_minor:number;total_minor:number;journal_entry_id:string|null;status:string;order_status:string;cost_center_id:string|null};
export function aftercareInvoice(db:DatabaseSync,accounting:AccountingService,actor:string,company:string,order:string){
  const invoice=db.prepare(`SELECT i.*,o.status AS order_status,w.cost_center_id FROM sales_invoices i
    JOIN orders o ON o.sales_invoice_id=i.id AND o.id=i.order_id AND o.company_id=i.company_id
    JOIN warehouses w ON w.id=i.warehouse_id AND w.company_id=i.company_id
    WHERE i.order_id=? AND i.company_id=?`).get(order,company) as AftercareInvoice|undefined;
  if(!invoice)throw new NotFoundException('Owned order invoice not found');
  accounting.assertWarehouseCostCenterAccess(actor,company,invoice.warehouse_id);return invoice;
}
export function aftercareCommand<T>(db:DatabaseSync,actor:string,company:string,action:string,key:string,input:unknown,work:()=>T):T{
  if(typeof key!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/.test(key))throw new BadRequestException('Stable Idempotency-Key required');
  const hash=createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const scope=`aftercare:${action}:${company}:${actor}`;
  const old=db.prepare('SELECT request_hash,response_json FROM idempotency_records WHERE scope=? AND idempotency_key=?').get(scope,key) as {request_hash:string;response_json:string}|undefined;
  if(old){if(old.request_hash!==hash)throw new ConflictException('Aftercare key reused with different details');return JSON.parse(old.response_json);}
  const result=work();db.prepare('INSERT INTO idempotency_records(scope,idempotency_key,request_hash,response_json) VALUES(?,?,?,?)').run(scope,key,hash,JSON.stringify(result));return result;
}
export function safeAmount(value:number,positive=false){if(!Number.isSafeInteger(value)||value<(positive?1:0))throw new ConflictException('Safe minor-unit amount required');return value;}
export function creditBalance(db:DatabaseSync,invoice:string){
  const row=db.prepare('SELECT * FROM invoice_aftercare_balances WHERE invoice_id=?').get(invoice) as {outstanding_minor:number;credit_created_minor:number;refunded_minor:number;reserved_minor:number;failure_closure_id:string|null}|undefined;
  if(!row)throw new NotFoundException('Invoice balance not found');
  for(const v of [row.outstanding_minor,row.credit_created_minor,row.refunded_minor,row.reserved_minor])safeAmount(v);
  const available=row.credit_created_minor-row.refunded_minor-row.reserved_minor;
  if(!Number.isSafeInteger(available)||available<0)throw new ConflictException('Customer credit requires reconciliation');return {...row,available_minor:available};
}
/** Asset choices are configured cash/bank/wallet accounts, never inventory or arbitrary receivables. */
export function payoutAccounts(db:DatabaseSync,company:string,currency:string){
  return db.prepare(`SELECT a.id,a.code,a.name_ar,CASE WHEN EXISTS(SELECT 1 FROM bank_accounts b WHERE b.ledger_account_id=a.id AND b.company_id=a.company_id AND b.is_active=1) THEN 'bank'
   WHEN EXISTS(SELECT 1 FROM wallet_accounts w WHERE w.ledger_account_id=a.id AND w.company_id=a.company_id AND w.is_active=1) THEN 'wallet' ELSE 'cash' END AS kind
   FROM accounts a JOIN companies c ON c.id=a.company_id WHERE a.company_id=? AND a.account_type='asset' AND a.is_active=1 AND a.is_posting=1
   AND (a.system_key='cash' OR EXISTS(SELECT 1 FROM bank_accounts b WHERE b.ledger_account_id=a.id AND b.company_id=a.company_id AND b.is_active=1)
    OR EXISTS(SELECT 1 FROM wallet_accounts w WHERE w.ledger_account_id=a.id AND w.company_id=a.company_id AND w.is_active=1))
   AND ((a.currency_mode='single' AND c.functional_currency=?) OR EXISTS(SELECT 1 FROM account_currency_support s WHERE s.account_id=a.id AND s.company_id=a.company_id AND s.currency=? AND s.is_active=1)) ORDER BY a.code`).all(company,currency,currency) as {id:string;code:string;name_ar:string;kind:string}[];
}
export function assertNoPendingPayment(db:DatabaseSync,invoice:string){
  if(db.prepare("SELECT 1 FROM customer_payment_proofs WHERE invoice_id=? AND status='pending'").get(invoice)||
    db.prepare("SELECT 1 FROM payment_intents WHERE invoice_id=?").get(invoice))throw new ConflictException('Reconcile payment proof/provider history with independently linked ledger evidence before aftercare');
}
