import type {DatabaseSync} from 'node:sqlite';
/** Called only AFTER the order's owner/manager authorization. */
export function customerReturnProjection(db:DatabaseSync,orderId:string){
 const row=db.prepare(`SELECT o.user_id AS owner_account_id,r.created_at AS customer_received_at,
  p.version,p.hours,p.received_at,p.deadline_at FROM orders o
  LEFT JOIN customer_order_receipts r ON r.order_id=o.id AND r.company_id=o.company_id
  LEFT JOIN customer_return_policy_snapshots p ON p.order_id=o.id AND p.company_id=o.company_id WHERE o.id=?`).get(orderId) as
  {owner_account_id:string;customer_received_at:string|null;version:string|null;hours:number|null;received_at:string|null;deadline_at:string|null}|undefined;
 if(!row)return {};
 const latest=db.prepare(`SELECT d.state,d.sales_return_id FROM customer_return_requests q
  LEFT JOIN customer_return_request_decisions d ON d.request_id=q.id
  WHERE q.order_id=? ORDER BY d.revision DESC LIMIT 1`).get(orderId) as {state:string|null;sales_return_id:string|null}|undefined;
 // Round 80 (Q5): the document number is read from the authoritative column
 // sales_returns.return_number (015 line 29: TEXT NOT NULL, UNIQUE(company_id,return_number)).
 // The round-79 candidate probing is gone, so a valid link can no longer surface null.
 let salesReturnNumber:string|null=null;
 if(latest?.sales_return_id){
  const document=db.prepare('SELECT return_number FROM sales_returns WHERE id=?').get(latest.sales_return_id) as {return_number:string}|undefined;
  salesReturnNumber=document?.return_number??null;
 }
 // Round 80 (Q7): the source is the refund EVENT stream (customer_refund_events, 065 lines 30-37),
 // not the request row, so kind='uncertain' is a real state of the refund lifecycle and is now
 // surfaced explicitly instead of being folded into 'requested'.
 const refund=db.prepare(`SELECT q.id,CASE
   WHEN EXISTS(SELECT 1 FROM customer_refund_events e WHERE e.request_id=q.id AND e.kind='posted') THEN 'posted'
   WHEN EXISTS(SELECT 1 FROM customer_refund_events e WHERE e.request_id=q.id AND e.kind='not_sent') THEN 'not_sent'
   WHEN EXISTS(SELECT 1 FROM customer_refund_events e WHERE e.request_id=q.id AND e.kind='uncertain') THEN 'uncertain'
   ELSE 'requested' END AS state FROM customer_refund_requests q
   JOIN sales_invoices i ON i.id=q.invoice_id AND i.company_id=q.company_id
   WHERE i.order_id=? ORDER BY q.created_at DESC,q.id DESC LIMIT 1`).get(orderId) as {id:string;state:string}|undefined;
 return {owner_account_id:row.owner_account_id,customer_received_at:row.customer_received_at,
  customer_return_policy:row.version?{version:row.version,hours:row.hours,received_at:row.received_at,deadline_at:row.deadline_at}:null,
  sales_return_number:salesReturnNumber,refund_state:refund?.state??'none'};
}
