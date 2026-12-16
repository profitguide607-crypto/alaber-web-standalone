import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseService } from '../database.service';
import { AccountingService } from './accounting.service';
import { recordedCommand } from '../commerce/command-decision';
import { aftercareCommand, aftercareInvoice, assertNoPendingPayment, creditBalance, payoutAccounts, safeAmount } from './aftercare-store';
export type RefundRequestInput={amountMinor:number;assetAccountId:string;reason:string;customerReturnRequestId?:string;salesReturnId?:string};
export type RefundEventInput={kind:'uncertain'|'posted'|'not_sent';note:string;evidenceReference?:string;confirmedExecuted?:boolean};
type RequestRow={id:string;invoice_id:string;company_id:string;customer_id:string;currency:string;amount_minor:number;asset_account_id:string;actor_id:string};
@Injectable()
export class CustomerRefundsService {
  constructor(private readonly store:DatabaseService,private readonly accounting:AccountingService){}
  private get db(){return this.store.database;}
  private permissions(actor:string,company:string,write=false){
    this.accounting.assertCompanyPermission(actor,company,write?'payments:write':'accounting:read');
    this.accounting.assertCompanyPermission(actor,company,'orders:write');
    this.accounting.assertCompanyPermission(actor,company,'accounting:read');
  }
  // Round 79 (D2): linking is optional. No link keeps today's behaviour; any link must
  // point at a fulfilled decision of the same company, order and invoice.
  private returnLink(company:string,invoiceId:string,orderId:string,requestId?:string,salesReturnId?:string){
    if(!requestId&&!salesReturnId)return;
    if(requestId&&!this.db.prepare(`SELECT 1 FROM customer_return_requests q
      JOIN customer_return_request_decisions d ON d.request_id=q.id AND d.state='fulfilled'
      JOIN sales_returns r ON r.id=d.sales_return_id AND r.company_id=q.company_id
      JOIN sales_invoices i ON i.id=r.invoice_id AND i.company_id=q.company_id AND i.order_id=q.order_id
      WHERE q.id=? AND q.company_id=? AND q.order_id=? AND i.id=?`).get(requestId,company,orderId,invoiceId))
      throw new ConflictException('Return request is not fulfilled for this invoice');
    if(requestId&&salesReturnId&&!this.db.prepare("SELECT 1 FROM customer_return_request_decisions WHERE request_id=? AND state='fulfilled' AND sales_return_id=?").get(requestId,salesReturnId))
      throw new ConflictException('Return document differs from the fulfilled decision');
    if(!requestId&&salesReturnId&&!this.db.prepare(`SELECT 1 FROM sales_returns r
      JOIN sales_invoices i ON i.id=r.invoice_id AND i.company_id=r.company_id WHERE r.id=? AND r.company_id=? AND i.id=?`).get(salesReturnId,company,invoiceId))
      throw new ConflictException('Return document is not in this invoice');
  }
  summary(actor:string,company:string,orderId:string){
    this.permissions(actor,company);
    const i=aftercareInvoice(this.db,this.accounting,actor,company,orderId);
    const balance=creditBalance(this.db,i.id);
    const requests=this.db.prepare(`SELECT q.id,q.amount_minor,q.currency,q.asset_account_id,q.reason,q.actor_id,q.created_at,
      COALESCE((SELECT e.kind FROM customer_refund_events e WHERE e.request_id=q.id AND e.kind IN ('posted','not_sent')),
      CASE WHEN EXISTS(SELECT 1 FROM customer_refund_events e WHERE e.request_id=q.id AND e.kind='uncertain') THEN 'uncertain' ELSE 'reserved' END) AS status,
      COALESCE(q.customer_return_request_id,q.sales_return_id) AS linked_return_id
      FROM customer_refund_requests q WHERE q.company_id=? AND q.invoice_id=? ORDER BY q.created_at,q.id`).all(company,i.id);
    const events=this.db.prepare(`SELECT e.id,e.request_id,e.kind,e.note,e.evidence_reference,e.actor_id,e.journal_entry_id,e.created_at
      FROM customer_refund_events e JOIN customer_refund_requests q ON q.id=e.request_id WHERE q.company_id=? AND q.invoice_id=? ORDER BY e.created_at,e.id`).all(company,i.id);
    const shipment=this.db.prepare('SELECT status FROM shipments WHERE order_id=? AND company_id=?').get(orderId,company);
    const policy=this.db.prepare('SELECT recognized_at FROM order_recognition_policies WHERE order_id=? AND company_id=?').get(orderId,company) as {recognized_at:string|null}|undefined;
    return {companyId:company,orderId,invoiceId:i.id,warehouseId:i.warehouse_id,currency:i.currency,totalMinor:i.total_minor,paidMinor:i.paid_minor,orderStatus:i.order_status,
      awaitingReceipt:!!policy&&!policy.recognized_at,shipment,balance,requests,events,assetAccounts:payoutAccounts(this.db,company,i.currency),
      payoutMode:'manual_evidence_recording_only',providerTransferInitiated:false};
  }
  request(actor:string,company:string,orderId:string,key:string,input:RefundRequestInput){
    this.permissions(actor,company,true);safeAmount(input.amountMinor,true);
    if(typeof input.reason!=='string'||input.reason.trim().length<10||input.reason.length>1000)throw new ConflictException('Documented refund reason required');
    aftercareInvoice(this.db,this.accounting,actor,company,orderId);
    return recordedCommand(this.db,{company,actor,family:'aftercare',resource:orderId,action:'refunds',key,legacyScope:`aftercare:refund-request:${company}:${actor}`},input,()=>{
      const invoice=aftercareInvoice(this.db,this.accounting,actor,company,orderId);
      const command={orderId,amountMinor:input.amountMinor,assetAccountId:input.assetAccountId,reason:input.reason.trim(),
        customerReturnRequestId:input.customerReturnRequestId??null,salesReturnId:input.salesReturnId??null};
      return aftercareCommand(this.db,actor,company,'refund-request',key,command,()=>{
        assertNoPendingPayment(this.db,invoice.id);
        if(creditBalance(this.db,invoice.id).available_minor<input.amountMinor)throw new ConflictException('Refund exceeds unreserved credit');
        if(!payoutAccounts(this.db,company,invoice.currency).some(a=>a.id===input.assetAccountId))throw new ConflictException('Configured active cash bank wallet account supporting invoice currency required');
        this.returnLink(company,invoice.id,orderId,input.customerReturnRequestId,input.salesReturnId);
        // Round 86: the 084 partial unique indexes (refund_one_per_return_request / refund_one_per_sales_return)
        // made a duplicate link impossible at the DB level, but a raw constraint error surfaced as a 500.
        // Refuse explicitly instead, inside the same transaction, so the caller sees a documented 409
        // and nothing is written. Migration 084 is untouched; this is the service-side guard of R79.
        if(input.customerReturnRequestId&&this.db.prepare('SELECT 1 FROM customer_refund_requests WHERE company_id=? AND customer_return_request_id=?').get(company,input.customerReturnRequestId))
          throw new ConflictException('Return request already has a refund; review instead of duplicating');
        if(input.salesReturnId&&this.db.prepare('SELECT 1 FROM customer_refund_requests WHERE company_id=? AND sales_return_id=?').get(company,input.salesReturnId))
          throw new ConflictException('Return document already has a refund; review instead of duplicating');
        const id=randomUUID();
        this.db.prepare('INSERT INTO customer_refund_requests(id,company_id,invoice_id,customer_id,currency,amount_minor,asset_account_id,reason,actor_id,request_hash,customer_return_request_id,sales_return_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(id,company,invoice.id,invoice.customer_id,invoice.currency,input.amountMinor,input.assetAccountId,command.reason,actor,createHash('sha256').update(JSON.stringify(command)).digest('hex'),input.customerReturnRequestId??null,input.salesReturnId??null);
        this.accounting.audit(actor,'refund.reserved','customer_refund',id,{invoiceId:invoice.id,amountMinor:input.amountMinor,currency:invoice.currency,payoutInitiated:false});
        return {id,companyId:company,orderId,invoiceId:invoice.id,amountMinor:input.amountMinor,currency:invoice.currency,status:'reserved',payoutInitiated:false};
      });
    });
  }
  event(actor:string,company:string,orderId:string,requestId:string,key:string,input:RefundEventInput){
    this.permissions(actor,company,true);
    if(!['uncertain','posted','not_sent'].includes(input.kind)||typeof input.note!=='string'||input.note.trim().length<10||input.note.length>1000)throw new ConflictException('Documented settlement decision required');
    const evidence=(input.evidenceReference??'').trim().toUpperCase();
    if(input.kind==='posted'&&(input.confirmedExecuted!==true||!/^[A-Z0-9][A-Z0-9._:/-]{5,119}$/.test(evidence)))throw new ConflictException('Explicit executed-payout confirmation and unique external reference required');
    if(input.kind==='not_sent')this.accounting.assertCompanyPermission(actor,company,'companies:manage');
    aftercareInvoice(this.db,this.accounting,actor,company,orderId);
    return recordedCommand(this.db,{company,actor,family:'aftercare',resource:orderId,action:`refunds/${requestId}/events`,key,legacyScope:`aftercare:refund-event:${company}:${actor}`},input,()=>{
      const invoice=aftercareInvoice(this.db,this.accounting,actor,company,orderId);
      const q=this.db.prepare('SELECT * FROM customer_refund_requests WHERE id=? AND company_id=? AND invoice_id=?').get(requestId,company,invoice.id) as RequestRow|undefined;
      if(!q)throw new NotFoundException('Refund request not found in order');
      const command={requestId,orderId,kind:input.kind,note:input.note.trim(),evidenceReference:evidence,confirmedExecuted:input.confirmedExecuted===true};
      return aftercareCommand(this.db,actor,company,'refund-event',key,command,()=>{
        if(this.db.prepare("SELECT 1 FROM customer_refund_events WHERE request_id=? AND kind IN ('posted','not_sent')").get(q.id))throw new ConflictException('Refund has a terminal decision; do not create a new payout');
        if(input.kind!=='uncertain'&&q.actor_id===actor)throw new ConflictException('Independent second authorized reviewer required');
        const balance=creditBalance(this.db,invoice.id);
        if(balance.reserved_minor<q.amount_minor)throw new ConflictException('Refund reservation requires reconciliation');
        let journal:string|null=null;
        if(input.kind==='posted'){
          assertNoPendingPayment(this.db,invoice.id);
          if(!payoutAccounts(this.db,company,q.currency).some(a=>a.id===q.asset_account_id))throw new ConflictException('Payout asset or currency is no longer valid; review, do not switch destination');
          if(this.db.prepare('SELECT 1 FROM customer_refund_payout_references WHERE company_id=? AND asset_account_id=? AND evidence_reference=?').get(company,q.asset_account_id,evidence))throw new ConflictException('Payout evidence already consumed');
          this.db.prepare('INSERT INTO customer_refund_payout_references(company_id,asset_account_id,evidence_reference,request_id) VALUES(?,?,?,?)').run(company,q.asset_account_id,evidence,q.id);
          journal=this.accounting.postEntryInTransaction(company,actor,{currency:q.currency,description:`إثبات صرف يدوي موثق لرصيد العميل ${q.id}`,
            lines:[{accountId:this.accounting.accountId(company,'customer_credits'),debitMinor:q.amount_minor,costCenterId:invoice.cost_center_id??undefined},{accountId:q.asset_account_id,creditMinor:q.amount_minor,costCenterId:invoice.cost_center_id??undefined}]},{type:'customer_refund',id:q.id}).id;
        }
        const id=randomUUID();
        this.db.prepare('INSERT INTO customer_refund_events(id,request_id,kind,note,evidence_reference,actor_id,journal_entry_id) VALUES(?,?,?,?,?,?,?)').run(id,q.id,input.kind,command.note,evidence||null,actor,journal);
        this.accounting.audit(actor,`refund.${input.kind}`,'customer_refund',q.id,{invoiceId:invoice.id,eventId:id,amountMinor:q.amount_minor,currency:q.currency,journalId:journal,payoutMode:'manual_evidence_recording_only',providerTransferInitiated:false});
        return {id,requestId:q.id,companyId:company,orderId,status:input.kind,journalId:journal,amountMinor:q.amount_minor,currency:q.currency,providerTransferInitiated:false};
      });
    });
  }
}
