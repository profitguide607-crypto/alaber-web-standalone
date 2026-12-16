import { activeUnlinkedGuest, orderOwnershipPrincipal, OrderPrincipal } from './guest-account-link';
import {BadRequestException,ConflictException,Injectable,NotFoundException} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {DatabaseService} from '../database.service';
import {AccountingService} from '../accounting/accounting.service';
import {accountingTransaction} from '../accounting/accounting-utils';
import {returnWindow} from './customer-return-policy';
type Order={id:string;company_id:string;user_id:string|null;guest_session_id:string|null;warehouse_id:string|null;status:string};
type Principal=OrderPrincipal;
function text(value:unknown){if(typeof value!=='string'||value.trim().length<3||value.trim().length>500||/[\u0000-\u0008\u000b-\u001f\u202a-\u202e\u2066-\u2069]/u.test(value))throw new BadRequestException('Invalid return request text');return value.trim();}
@Injectable()
export class CustomerReturnService {
 constructor(private readonly store:DatabaseService,private readonly accounting:AccountingService){}
 private get db(){return this.store.database;}
 private order(id:string){const row=this.db.prepare('SELECT id,company_id,user_id,guest_session_id,warehouse_id,status FROM orders WHERE id=?').get(id) as Order|undefined;if(!row)throw new NotFoundException('Order not found');return row;}
 private user(actor:string,o:Order):Principal {
  const principal=orderOwnershipPrincipal(this.db,actor,o);
  if(!principal)throw new NotFoundException('Order not found');
  return principal;
 }
 private guest(token:string,o:Order):Principal {
  const g=activeUnlinkedGuest(this.db,token);
  if(!g||g.id!==o.guest_session_id||g.company_id!==o.company_id||g.warehouse_id!==o.warehouse_id)throw new NotFoundException('Order not found');
  return {user:null,guest:g.id,key:'guest:'+g.id,actor:null};
 }
 private current(q:Record<string,unknown>){const d=this.db.prepare('SELECT revision,state,note,sales_return_id,created_at FROM customer_return_request_decisions WHERE request_id=? ORDER BY revision DESC LIMIT 1').get(q.id as string) as Record<string,unknown>|undefined;return {...q,state:d?.state??'pending_review',revision:d?.revision??0,decision_note:d?.note??null,sales_return_id:d?.sales_return_id??null};}
 private submit(o:Order,p:Principal,reason:unknown,authorize:()=>Principal){const body=text(reason);return accountingTransaction(this.db,()=>{
  if(authorize().key!==p.key)throw new NotFoundException('Order not found');
  const prior=this.db.prepare('SELECT * FROM customer_return_requests WHERE company_id=? AND order_id=? AND principal_key=?').get(o.company_id,o.id,p.key) as Record<string,unknown>|undefined;
  if(prior){if(prior.reason!==body)throw new ConflictException('Existing return request has different details');return this.current(prior);}
  if(o.status!=='delivered'||!this.db.prepare('SELECT 1 FROM customer_order_receipts WHERE order_id=? AND company_id=?').get(o.id,o.company_id))throw new ConflictException('Confirmed customer receipt required');
  const snapshot=this.db.prepare('SELECT version,received_at,deadline_at FROM customer_return_policy_snapshots WHERE order_id=? AND company_id=?').get(o.id,o.company_id) as {version:string;received_at:string;deadline_at:string}|undefined;
  const window=returnWindow(snapshot,new Date().toISOString());if(!window.allowed)throw new ConflictException('Return request window closed');
  const id=randomUUID();this.db.prepare('INSERT INTO customer_return_requests(id,company_id,order_id,user_id,guest_session_id,principal_key,reason,manual_policy_review) VALUES(?,?,?,?,?,?,?,?)').run(id,o.company_id,o.id,p.user,p.guest,p.key,body,window.manual_policy_review?1:0);
  this.accounting.audit(p.actor,'customer.return.requested','return_request',id,{companyId:o.company_id,orderId:o.id,manualPolicyReview:window.manual_policy_review,guestSessionId:p.guest});
  return this.current(this.db.prepare('SELECT * FROM customer_return_requests WHERE id=?').get(id) as Record<string,unknown>);
 });}
 submitUser(actor:string,id:string,reason:unknown){const o=this.order(id);return this.submit(o,this.user(actor,o),reason,()=>this.user(actor,this.order(id)));}
 submitGuest(token:string,id:string,reason:unknown){const o=this.order(id);return this.submit(o,this.guest(token,o),reason,()=>this.guest(token,this.order(id)));}
 listUser(actor:string,id:string){const o=this.order(id);let p:Principal|undefined;
  if(orderOwnershipPrincipal(this.db,actor,o))p=this.user(actor,o);else {this.accounting.assertCompanyPermission(actor,o.company_id,'orders:read:any');this.accounting.assertCompanyPermission(actor,o.company_id,'screen:order-management');}
  const q=p?this.db.prepare('SELECT * FROM customer_return_requests WHERE company_id=? AND order_id=? AND principal_key=?').all(o.company_id,id,p.key):this.db.prepare('SELECT * FROM customer_return_requests WHERE company_id=? AND order_id=?').all(o.company_id,id);
  return q.map(r=>this.current(r as Record<string,unknown>));
 }
 listGuest(token:string,id:string){const o=this.order(id),p=this.guest(token,o);return this.db.prepare('SELECT * FROM customer_return_requests WHERE company_id=? AND order_id=? AND principal_key=?').all(o.company_id,id,p.key).map(r=>this.current(r as Record<string,unknown>));}
 review(actor:string,company:string,id:string,input:{state:string;note:string;expectedRevision:number;salesReturnId?:string;idempotencyKey?:string}){
  this.accounting.assertCompanyPermission(actor,company,'orders:write');this.accounting.assertCompanyPermission(actor,company,'orders:read:any');this.accounting.assertCompanyPermission(actor,company,'screen:order-management');
  const note=text(input.note);if(!['reviewing','rejected','fulfilled'].includes(input.state)||!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0)throw new BadRequestException('Invalid return review');
  if((input.state==='fulfilled')!==!!input.salesReturnId)throw new BadRequestException('A fulfilled request requires its authoritative return document');
  const key=(input.idempotencyKey??'').trim();
  if(key&&key.length>128)throw new BadRequestException('Invalid review idempotency key');
  return accountingTransaction(this.db,()=>{
   const row=this.db.prepare('SELECT * FROM customer_return_requests WHERE id=? AND company_id=?').get(id,company) as Record<string,unknown>|undefined;if(!row)throw new NotFoundException();
   // Round 79: an explicit key replays the stored decision before the CAS guard, so a retry
   // of the same review never depends on expectedRevision and never writes again.
   if(key){
    const saved=this.db.prepare('SELECT state,note,sales_return_id FROM customer_return_request_decisions WHERE request_id=? AND idempotency_key=?').get(id,key) as {state:string;note:string;sales_return_id:string|null}|undefined;
    if(saved){
     if(saved.state!==input.state||saved.note!==note||(saved.sales_return_id??null)!==(input.salesReturnId??null))throw new ConflictException('Review key reused with different details');
     return this.current(row);
    }
   }
   const prior=this.current(row);if(prior.state===input.state&&prior.decision_note===note&&(prior.sales_return_id??null)===(input.salesReturnId??null))return prior;
   if(prior.state==='fulfilled'||prior.state==='rejected'||prior.revision!==input.expectedRevision)throw new ConflictException('Return review changed or closed');
   if(input.salesReturnId&&!this.db.prepare('SELECT 1 FROM sales_returns r JOIN sales_invoices i ON i.id=r.invoice_id AND i.company_id=r.company_id WHERE r.id=? AND r.company_id=? AND i.order_id=?').get(input.salesReturnId,company,row.order_id as string))throw new ConflictException('Return document does not belong to this request');
   this.db.prepare('INSERT INTO customer_return_request_decisions(id,request_id,revision,state,note,actor_id,sales_return_id,idempotency_key) VALUES(?,?,?,?,?,?,?,?)').run(randomUUID(),id,prior.revision+1,input.state,note,actor,input.salesReturnId??null,key||null);
   this.accounting.audit(actor,'customer.return.reviewed','return_request',id,{companyId:company,state:input.state,revision:prior.revision+1});return this.current(row);
  });
 }
}
