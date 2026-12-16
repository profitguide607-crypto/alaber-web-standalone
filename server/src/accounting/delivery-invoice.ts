import { ConflictException } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import type { AccountingService, JournalLineInput } from './accounting.service';

export type InvoiceDelivery={order_id:string;company_id:string;service_variant_id:string;revenue_account_id:string;fee_minor:number;label:string;currency:string;method_revision:number};
export function invoiceDelivery(db:DatabaseSync,orderId:string):InvoiceDelivery|undefined{
  return db.prepare('SELECT * FROM order_delivery_snapshots WHERE order_id=?').get(orderId) as InvoiceDelivery|undefined;
}
/** Posting always uses the immutable order snapshot, never today's method price/account. */
export function invoiceRevenueLines(db:DatabaseSync,accounting:AccountingService,company:string,orderId:string,invoiceId:string,netTotal:number,costCenterId?:string):JournalLineInput[]{
  const delivery=invoiceDelivery(db,orderId);
  const out:JournalLineInput[]=[];
  let deliveryNet=0;
  if(delivery){
    if(delivery.company_id!==company)throw new ConflictException('Delivery company mismatch');
    const rows=db.prepare('SELECT net_line_total_minor,item_kind FROM sales_invoice_lines WHERE invoice_id=? AND variant_id=?').all(invoiceId,delivery.service_variant_id) as {net_line_total_minor:number;item_kind:string}[];
    if(rows.length!==1||rows[0].item_kind!=='service')throw new ConflictException('Shipping invoice service mismatch');
    deliveryNet=rows[0].net_line_total_minor;
    if(!db.prepare("SELECT 1 FROM accounts WHERE id=? AND company_id=? AND account_type='revenue' AND is_posting=1 AND is_active=1").get(delivery.revenue_account_id,company))throw new ConflictException('Shipping revenue snapshot account requires review');
    if(deliveryNet>0)out.push({accountId:delivery.revenue_account_id,creditMinor:deliveryNet,description:`إيراد توصيل: ${delivery.label}`,costCenterId});
  }
  const goodsNet=netTotal-deliveryNet;
  if(!Number.isSafeInteger(goodsNet)||goodsNet<0)throw new ConflictException('Invoice revenue allocation invalid');
  if(goodsNet>0)out.push({accountId:accounting.accountId(company,'sales'),creditMinor:goodsNet,description:'إيراد بيع البضائع',costCenterId});
  return out;
}

/** Shopper/guest snapshot contains no internal ledger link or service mapping. */
export function publicInvoiceDelivery(db:DatabaseSync,orderId:string){
  const row=invoiceDelivery(db,orderId) as (InvoiceDelivery & {method_id:string;method_revision:number;quote_hash:string})|undefined;
  return row?{method_id:row.method_id,method_revision:row.method_revision,label:row.label,currency:row.currency,fee_minor:row.fee_minor,quote_hash:row.quote_hash}:undefined;
}
