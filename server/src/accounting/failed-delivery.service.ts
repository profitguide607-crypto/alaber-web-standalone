import { ConflictException, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseService } from '../database.service';
import { AccountingService } from './accounting.service';
import { recordedCommand } from '../commerce/command-decision';
import { aftercareCommand, aftercareInvoice, assertNoPendingPayment, safeAmount } from './aftercare-store';
import { receiptPolicy } from './receipt-accounting';
import { deferredInventoryAccounts } from './deferred-inventory-accounts';
import { MarketplaceCommissionService } from '../marketplace/marketplace-commission.service';
export type FailureInput={reason:string;stockReturned:boolean;expectedPaidMinor:number};
@Injectable()
export class FailedDeliveryService {
  constructor(private readonly store:DatabaseService,private readonly accounting:AccountingService,private readonly commissions:MarketplaceCommissionService){}
  close(actor:string,company:string,orderId:string,key:string,input:FailureInput){
    for(const permission of ['orders:write','inventory:write','accounting:write','accounting:read'])this.accounting.assertCompanyPermission(actor,company,permission);
    if(input.stockReturned!==true||typeof input.reason!=='string'||input.reason.trim().length<10||input.reason.length>1000)throw new ConflictException('Physical return and a documented reason are required');
    safeAmount(input.expectedPaidMinor);
    const db=this.store.database;
    aftercareInvoice(db,this.accounting,actor,company,orderId);
    return recordedCommand(db,{company,actor,family:'aftercare',resource:orderId,action:'failed-delivery',key,legacyScope:`aftercare:failed-delivery:${company}:${actor}`},input,()=>{
      const invoice=aftercareInvoice(db,this.accounting,actor,company,orderId);
      const command={orderId,reason:input.reason.trim(),stockReturned:true,expectedPaidMinor:input.expectedPaidMinor};
      return aftercareCommand(db,actor,company,'failed-delivery',key,command,()=>{
        const policy=receiptPolicy(db,orderId);
        if(!policy||policy.recognized_at||invoice.order_status!=='shipped'||!['issued','partially_paid','paid'].includes(invoice.status))throw new ConflictException('Only unrecognized shipped invoices use failed-delivery closure');
        if(invoice.paid_minor!==input.expectedPaidMinor)throw new ConflictException('Payments changed; review the amount before closure');
        if(db.prepare('SELECT 1 FROM customer_order_receipts WHERE order_id=?').get(orderId)||db.prepare('SELECT 1 FROM failed_delivery_closures WHERE invoice_id=?').get(invoice.id)||db.prepare('SELECT 1 FROM sales_returns WHERE invoice_id=?').get(invoice.id))throw new ConflictException('Receipt/closure/return already exists; evidence review required');
        const shipment=db.prepare('SELECT id,status FROM shipments WHERE order_id=? AND company_id=?').get(orderId,company) as {id:string;status:string}|undefined;
        if(!shipment||shipment.status!=='delivery_failed')throw new ConflictException('Explicit failed shipment required');
        assertNoPendingPayment(db,invoice.id);
        const parts=db.prepare(`SELECT s.component_variant_id,sum(s.quantity) AS quantity,sum(s.total_cost_minor) AS cost
         FROM sales_invoice_stock_lines s JOIN sales_invoice_lines l ON l.id=s.invoice_line_id WHERE l.invoice_id=? GROUP BY s.component_variant_id`).all(invoice.id) as {component_variant_id:string;quantity:number;cost:number}[];
        const cost=safeAmount(parts.reduce((n,p)=>n+safeAmount(p.cost),0));
        let reversalId:string|null=null;
        if(cost>0){
          if(!invoice.journal_entry_id)throw new ConflictException('Transit journal missing');
          const configured=deferredInventoryAccounts(db,company,invoice.warehouse_id);
          const lines=db.prepare(`SELECT l.account_id,l.debit_minor,l.credit_minor FROM journal_lines l JOIN accounts a ON a.id=l.account_id AND a.company_id=l.company_id WHERE l.journal_entry_id=? AND l.company_id=?`).all(invoice.journal_entry_id,company) as {account_id:string;debit_minor:number;credit_minor:number}[];
          if(lines.length!==2||!lines.some(l=>l.account_id===configured.transitAccountId&&l.debit_minor===cost&&l.credit_minor===0)||!lines.some(l=>l.account_id===configured.inventoryAccountId&&l.credit_minor===cost&&l.debit_minor===0))throw new ConflictException('Journal is not the exact deferred transit posting; do not reverse income by inference');
          reversalId=this.accounting.reverseEntryInTransaction(actor,company,invoice.journal_entry_id,input.reason).id;
        }else if(parts.length>0||invoice.journal_entry_id){throw new ConflictException('Zero-cost physical inventory requires a separately validated stock-return contract');}
        if(parts.length&& !reversalId)throw new ConflictException('Stock reversal ledger required');
        for(const part of parts){
          safeAmount(part.quantity,true);
          if(!Number.isSafeInteger(part.cost/part.quantity))throw new ConflictException('Stock cost cannot be restored exactly; warehouse evidence review required');
          const original=db.prepare(`SELECT quantity_delta,unit_cost_minor FROM inventory_movements WHERE company_id=? AND warehouse_id=? AND movement_type='sale' AND source_id=?`).get(company,invoice.warehouse_id,`${invoice.id}:${part.component_variant_id}`) as {quantity_delta:number;unit_cost_minor:number}|undefined;
          if(!original||original.quantity_delta!==-part.quantity||original.unit_cost_minor!==part.cost/part.quantity)throw new ConflictException('Original dispatch stock evidence differs');
          db.prepare(`INSERT INTO inventory_movements(id,company_id,warehouse_id,variant_id,movement_type,quantity_delta,unit_cost_minor,source_type,source_id,created_by,journal_entry_id)
            VALUES(?,?,?,?,'sale_reversal',?,?,'invoice_reversal',?,?,?)`).run(randomUUID(),company,invoice.warehouse_id,part.component_variant_id,part.quantity,original.unit_cost_minor,`${invoice.id}:${part.component_variant_id}`,actor,reversalId);
        }
        let advanceJournal:string|null=null;
        if(invoice.paid_minor>0){
          const advances=db.prepare("SELECT id FROM accounts WHERE company_id=? AND system_key='customer_advances' AND is_posting=1 AND is_active=1").get(company) as {id:string}|undefined;
          if(!advances)throw new ConflictException('Configured customer advances account required');
          const receipts=db.prepare('SELECT id,amount_minor,journal_entry_id FROM payment_receipts WHERE invoice_id=? AND company_id=?').all(invoice.id,company) as {id:string;amount_minor:number;journal_entry_id:string}[];
          if(receipts.reduce((n,r)=>n+safeAmount(r.amount_minor,true),0)!==invoice.paid_minor)throw new ConflictException('Immutable receipts differ from paid snapshot');
          for(const r of receipts){const credits=db.prepare('SELECT COALESCE(sum(credit_minor-debit_minor),0) AS amount FROM journal_lines WHERE journal_entry_id=? AND company_id=? AND account_id=?').get(r.journal_entry_id,company,advances.id) as {amount:number};
            if(credits.amount!==r.amount_minor)throw new ConflictException('Historic payment was not posted to advances; reconcile before failure closure');}

          const credit=this.accounting.accountId(company,'customer_credits');
          advanceJournal=this.accounting.postEntryInTransaction(company,actor,{currency:invoice.currency,description:`تحويل دفعة الطلب الفاشل إلى رصيد عميل ${orderId}`,
            lines:[{accountId:advances.id,debitMinor:invoice.paid_minor,costCenterId:invoice.cost_center_id??undefined},{accountId:credit,creditMinor:invoice.paid_minor,costCenterId:invoice.cost_center_id??undefined}]},{type:'failed_delivery_credit',id:orderId}).id;
        }
        this.commissions.reverseForOrder(company,orderId,actor,input.reason);
        const id=randomUUID();
        db.prepare('INSERT INTO failed_delivery_closures(id,company_id,order_id,invoice_id,request_hash,reason,expected_paid_minor,customer_credit_minor,stock_reversal_journal_id,advance_release_journal_id,actor_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
          .run(id,company,orderId,invoice.id,createHash('sha256').update(JSON.stringify(command)).digest('hex'),command.reason,invoice.paid_minor,invoice.paid_minor,reversalId,advanceJournal,actor);
        db.prepare("UPDATE orders SET status='cancelled',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND company_id=?").run(orderId,company);
        this.accounting.audit(actor,'delivery.failed_closed','order',orderId,{companyId:company,closureId:id,warehouseReturnConfirmed:true,creditMinor:invoice.paid_minor,cashRefunded:false});
        return {id,orderId,companyId:company,invoiceId:invoice.id,status:'failed_delivery_closed',customerCreditMinor:invoice.paid_minor,currency:invoice.currency,stockReversalJournalId:reversalId,advanceReleaseJournalId:advanceJournal,cashRefunded:false};
      });
    });
  }
}
