import { activeUnlinkedGuest, orderOwnershipPrincipal } from './guest-account-link';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database.service';
import { AccountingService } from '../accounting/accounting.service';
import { recognizeReceipt } from '../accounting/receipt-accounting';
import { accountingTransaction } from '../accounting/accounting-utils';
import {returnPolicySnapshot} from './customer-return-policy';
export type ReceiptInput={mode:'paid'|'credit';undertaking?:string};
@Injectable()
export class CustomerReceiptService {
  constructor(private readonly store:DatabaseService,private readonly accounting:AccountingService) {}
  confirmUser(actor:string,orderId:string,input:ReceiptInput) {
    const db=this.store.database;
    const authorize=()=>{
      const order=db.prepare('SELECT user_id,company_id,warehouse_id,guest_session_id FROM orders WHERE id=?')
        .get(orderId) as {user_id:string;company_id:string;warehouse_id:string|null;guest_session_id:string|null}|undefined;
      const principal=order&&orderOwnershipPrincipal(db,actor,order);
      if(!principal) throw new NotFoundException('Order not found');
      return principal;
    };
    const principal=authorize();
    return this.confirm(orderId,input,actor,principal.guest,authorize);
  }
  confirmGuest(token:string,orderId:string,input:ReceiptInput) {
    const db=this.store.database;
    const authorize=()=>{
      const guest=activeUnlinkedGuest(db,token);
      if(!guest||!db.prepare('SELECT 1 FROM orders WHERE id=? AND guest_session_id=? AND company_id=? AND warehouse_id=?')
        .get(orderId,guest.id,guest.company_id,guest.warehouse_id)) throw new NotFoundException('Guest order not found');
      return guest;
    };
    const guest=authorize();
    return this.confirm(orderId,input,null,guest.id,authorize);
  }
  private confirm(orderId:string,input:ReceiptInput,actor:string|null,guest:string|null,authorize:()=>unknown) {
    if(!['paid','credit'].includes(input.mode)||typeof (input.undertaking??'')!=='string') throw new BadRequestException('Invalid receipt');
    const undertaking=(input.undertaking??'').trim();
    if(undertaking.length>500) throw new BadRequestException('Undertaking exceeds 500 characters');
    const db=this.store.database;
    return accountingTransaction(db,()=>{
      authorize(); // Recheck under the same write lock, before idempotent reads or financial work.
      const old=db.prepare('SELECT * FROM customer_order_receipts WHERE order_id=?').get(orderId) as Record<string,unknown>|undefined;
      if(old) {
        if(old.mode!==input.mode||old.undertaking!==undertaking) throw new ConflictException('Receipt already confirmed with different details');
        return old;
      }
      const order=db.prepare(`SELECT o.company_id,o.user_id,o.status,i.status AS invoice_status,i.total_minor,i.paid_minor
        FROM orders o JOIN sales_invoices i ON i.id=o.sales_invoice_id AND i.company_id=o.company_id WHERE o.id=?`)
        .get(orderId) as {company_id:string;user_id:string;status:string;invoice_status:string;total_minor:number;paid_minor:number}|undefined;
      if(!order||order.status!=='shipped'||!['issued','partially_paid','paid'].includes(order.invoice_status)) throw new ConflictException('Shipped order with valid invoice required');
      const balance=order.total_minor-order.paid_minor;
      if((input.mode==='paid'&&balance!==0)||(input.mode==='credit'&&(balance<=0||undertaking.length<3))) throw new ConflictException('Receipt mode must match payment ledger; credit requires undertaking');
      if(input.mode==='credit'&&!db.prepare(`SELECT 1 FROM sales_invoices i JOIN customers c ON c.id=i.customer_id AND c.company_id=i.company_id
        WHERE i.order_id=? AND i.company_id=? AND c.customer_type='credit' AND c.credit_status='approved'`).get(orderId,order.company_id))
        throw new ConflictException('Approved customer credit is required; unpaid cash is not credit');
      // This is an authorized domain event, not a customer-facing journal API.
      recognizeReceipt(db,this.accounting,orderId,null);
      db.prepare('INSERT INTO customer_order_receipts(order_id,company_id,mode,undertaking,actor_id,guest_session_id) VALUES(?,?,?,?,?,?)')
        .run(orderId,order.company_id,input.mode,undertaking,actor,guest);
      const recorded=db.prepare('SELECT created_at FROM customer_order_receipts WHERE order_id=?').get(orderId) as {created_at:string};
      const policy=returnPolicySnapshot(recorded.created_at);
      db.prepare('INSERT INTO customer_return_policy_snapshots(order_id,company_id,received_at,deadline_at,hours,version) VALUES(?,?,?,?,?,?)').run(orderId,order.company_id,policy.received_at,policy.deadline_at,policy.hours,policy.version);
      db.prepare("UPDATE orders SET status='delivered',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").run(orderId);
      const shipment=db.prepare('SELECT id FROM shipments WHERE company_id=? AND order_id=?').get(order.company_id,orderId) as {id:string}|undefined;
      if(shipment) {
        db.prepare("UPDATE shipments SET status='delivered',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").run(shipment.id);
        db.prepare("INSERT INTO shipment_events(id,company_id,shipment_id,status,actor_user_id) VALUES(?,?,?,'delivered',?)")
          .run(randomUUID(),order.company_id,shipment.id,actor??order.user_id);
      }
      db.prepare("INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,'customer.receipt_confirmed','order',?,?)")
        .run(randomUUID(),actor,orderId,JSON.stringify({mode:input.mode,balanceMinor:balance,guestSessionId:guest,orderSessionClosed:true}));
      return db.prepare('SELECT * FROM customer_order_receipts WHERE order_id=?').get(orderId);
    });
  }
}
