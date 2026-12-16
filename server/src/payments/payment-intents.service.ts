import { createHash, randomUUID } from 'node:crypto';
import { accountingTransaction } from '../accounting/accounting-utils';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AccountingService } from '../accounting/accounting.service';
import { DatabaseService } from '../database.service';
import { PaymentIntentWebhookDto } from './payments.dto';
import { NotificationsService } from '../notifications/notifications.service';

@Injectable()
export class PaymentIntentsService {
  constructor(private readonly store: DatabaseService, private readonly accounting: AccountingService, private readonly notifications: NotificationsService = new NotificationsService(store)) {}
  private get db() { return this.store.database; }

  create(userId: string, companyId: string, invoiceId: string, methodId: string) {
    return accountingTransaction(this.db,()=>{
    const invoice = this.db.prepare(`SELECT i.id,i.customer_id,i.currency,i.total_minor,i.paid_minor,i.status
      FROM sales_invoices i JOIN orders o ON o.id=i.order_id AND o.sales_invoice_id=i.id AND o.company_id=i.company_id
      JOIN customers c ON c.id=i.customer_id AND c.company_id=i.company_id AND c.user_id=o.user_id
      JOIN user_company_access a ON a.company_id=i.company_id AND a.user_id=o.user_id
      JOIN user_company_roles ur ON ur.user_id=a.user_id AND ur.company_id=a.company_id
      JOIN roles r ON r.id=ur.role_id AND r.code='customer'
      WHERE i.id=? AND i.company_id=? AND o.user_id=? AND i.status IN ('issued','partially_paid')`).get(invoiceId, companyId, userId) as { id:string; customer_id:string; currency:string; total_minor:number; paid_minor:number; status:string } | undefined;
    if (!invoice) throw new NotFoundException('Owned company invoice not found');
    const amount = (this.db.prepare('SELECT outstanding_minor FROM invoice_aftercare_balances WHERE invoice_id=?').get(invoice.id) as {outstanding_minor:number}).outstanding_minor;
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new ConflictException('Invoice has no outstanding balance');
    const method = this.db.prepare(`SELECT m.id,m.currency FROM customer_payment_methods m
      LEFT JOIN bank_accounts b ON b.id=m.bank_account_id AND b.company_id=m.company_id AND b.is_active=1
      LEFT JOIN wallet_accounts w ON w.id=m.wallet_account_id AND w.company_id=m.company_id AND w.is_active=1
      LEFT JOIN accounts ba ON ba.id=b.ledger_account_id AND ba.company_id=b.company_id AND ba.account_type='asset' AND ba.is_posting=1 AND ba.is_active=1
      LEFT JOIN accounts wa ON wa.id=w.ledger_account_id AND wa.company_id=w.company_id AND wa.account_type='asset' AND wa.is_posting=1 AND wa.is_active=1
      WHERE m.id=? AND m.company_id=? AND m.is_active=1 AND m.currency=? AND ((m.transfer_type='bank_transfer' AND ba.id IS NOT NULL) OR (m.transfer_type='wallet_transfer' AND (wa.id IS NOT NULL OR ba.id IS NOT NULL)))`).get(methodId, companyId, invoice.currency) as { id:string; currency:string } | undefined;
    if (!method) throw new NotFoundException('Active company payment method not found');
    const existing = this.db.prepare(`SELECT id,method_id,nonce,amount_minor,currency,status,expires_at FROM payment_intents
      WHERE company_id=? AND invoice_id=? AND status IN ('awaiting_user_action','returned','pending_provider') ORDER BY created_at DESC LIMIT 1`).get(companyId, invoiceId) as Record<string, unknown> | undefined;
    if(existing){
      if(existing.method_id!==methodId||existing.amount_minor!==amount||existing.currency!==invoice.currency)throw new ConflictException('Existing payment intent differs; reconcile before selecting another method');
      return { ...existing, companyId, invoiceId, methodId:existing.method_id };
    }
    if(this.db.prepare('SELECT 1 FROM payment_intents WHERE company_id=? AND invoice_id=?').get(companyId,invoiceId))throw new ConflictException('Prior provider intent requires reconciliation; do not create a replacement payment');
    const id = randomUUID(), nonce = randomUUID();
    this.db.prepare(`INSERT INTO payment_intents(id,company_id,invoice_id,customer_id,method_id,amount_minor,currency,nonce,expires_at)
      VALUES(?,?,?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 minutes'))`).run(id, companyId, invoiceId, invoice.customer_id, methodId, amount, invoice.currency, nonce);
    this.notifications.enqueueForPermission({ companyId, type: 'payment_intent_created', entityType: 'payment_intent', entityId: id,
      titleAr: 'بدء عملية دفع', titleEn: 'Payment started', bodyAr: `بدأ العميل عملية دفع للفاتورة ${invoiceId}`, bodyEn: `A payment was started for invoice ${invoiceId}`, actionPath: `/admin/payments/intents/${id}`, dedupeKey: `payment-intent:${id}:created` }, 'payments:write', `payment-intent-created:${id}`);
    return { id, companyId, invoiceId, methodId, amountMinor: amount, currency: invoice.currency, nonce, status: 'awaiting_user_action' };
    });
  }

  createAttempt(userId: string, companyId: string, intentId: string, packageName: string) {
    return accountingTransaction(this.db,()=>{
    const intent = this.ownedIntent(userId, companyId, intentId);
    if(!['awaiting_user_action','returned'].includes(intent.status))throw new ConflictException('Payment attempt requires active user-action state; reconcile pending or terminal evidence');
    if (new Date(intent.expires_at).getTime() <= Date.now()) throw new ConflictException('Payment intent has expired');
    const existing=this.db.prepare('SELECT id,package_name,status FROM payment_attempts WHERE intent_id=? ORDER BY created_at,id LIMIT 1').get(intentId) as {id:string;package_name:string;status:string}|undefined;
    if(existing){
      if(existing.package_name!==packageName.trim()||existing.status!=='awaiting_user_action'||intent.status!=='awaiting_user_action')throw new ConflictException('Prior payment attempt requires reconciliation; do not relaunch with another identity');
      return {id:existing.id,intentId,packageName:existing.package_name,status:existing.status,returnUri:`alaberpay://return/payment?intent_id=${encodeURIComponent(intentId)}&nonce=${encodeURIComponent(intent.nonce)}`};
    }
    const id = randomUUID();
    this.db.prepare(`INSERT INTO payment_attempts(id,intent_id,package_name) VALUES(?,?,?)`).run(id, intentId, packageName.trim());
    this.db.prepare(`UPDATE payment_intents SET updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).run(intentId);
    return { id, intentId, packageName: packageName.trim(), status: 'awaiting_user_action', returnUri: `alaberpay://return/payment?intent_id=${encodeURIComponent(intentId)}&nonce=${encodeURIComponent(intent.nonce)}` };
    });
  }

  markReturned(userId: string, companyId: string, intentId: string) {
    return accountingTransaction(this.db,()=>{
    const intent = this.ownedIntent(userId, companyId, intentId);
    if(!['awaiting_user_action','returned'].includes(intent.status))return {id:intent.id,status:intent.status,verificationRequired:true,accountingPosting:'pending_reconciliation'};
    this.db.prepare(`UPDATE payment_intents SET status='returned',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND status IN ('awaiting_user_action','returned')`).run(intentId);
    this.db.prepare(`UPDATE payment_attempts SET status='returned',returned_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE intent_id=? AND status='awaiting_user_action'`).run(intentId);
    this.notifications.enqueueForPermission({ companyId, type: 'payment_intent_returned', entityType: 'payment_intent', entityId: intentId,
      titleAr: 'عودة من تطبيق الدفع', titleEn: 'Returned from payment app', bodyAr: `عاد العميل من تطبيق الدفع للفاتورة ${intent.invoice_id}`, bodyEn: `The customer returned from the payment app for invoice ${intent.invoice_id}`, actionPath: `/admin/payments/intents/${intentId}`, dedupeKey: `payment-intent:${intentId}:returned` }, 'payments:write', `payment-intent-returned:${intentId}`);
    return { id: intentId, status: 'returned', verificationRequired: true };
    });
  }

  webhook(provider: string, input: PaymentIntentWebhookDto) {
    if(typeof provider!=='string'||!/^[A-Za-z0-9._-]{1,80}$/.test(provider))throw new ConflictException('Invalid configured provider');
    if(input.status==='succeeded'&&(!Number.isSafeInteger(input.amountMinor)||input.amountMinor!<=0||!input.currency||!input.externalReference?.trim()))throw new ConflictException('Successful provider evidence requires amount currency and external reference');
    const canonical=JSON.stringify({eventId:input.eventId,intentId:input.intentId,status:input.status,amountMinor:input.amountMinor??null,currency:input.currency??null,externalReference:input.externalReference??null});
    const payloadHash='sha256:'+createHash('sha256').update(canonical).digest('hex');
    const legacyPayloadHash=Buffer.from(JSON.stringify(input)).toString('base64url');
    return accountingTransaction(this.db,()=>{
    const duplicate=this.db.prepare('SELECT id,intent_id,payload_hash FROM payment_provider_events WHERE provider=? AND event_id=?').get(provider,input.eventId) as {id:string;intent_id:string;payload_hash:string}|undefined;
    if(duplicate){
      if(duplicate.intent_id!==input.intentId||![payloadHash,legacyPayloadHash].includes(duplicate.payload_hash))throw new ConflictException('Provider event key reused with different evidence');
      return {accepted:true,duplicate:true,intentId:input.intentId,accountingPosting:'pending_reconciliation'};
    }
    const intent = this.db.prepare('SELECT id,company_id,amount_minor,currency,status FROM payment_intents WHERE id=?').get(input.intentId) as { id:string; company_id:string; amount_minor:number; currency:string; status:string } | undefined;
    if (!intent) throw new NotFoundException('Payment intent not found');
    if (input.amountMinor != null && input.amountMinor !== intent.amount_minor) throw new ConflictException('Provider amount does not match payment intent');
    if (input.currency != null && input.currency !== intent.currency) throw new ConflictException('Provider currency does not match payment intent');
    this.db.prepare('INSERT INTO payment_provider_events(id,provider,event_id,intent_id,payload_hash) VALUES(?,?,?,?,?)').run(randomUUID(), provider, input.eventId, input.intentId, payloadHash);
    // Success is terminal: an out-of-order pending/failed event must not undo it.
    // A later success can still resolve a previously failed/pending intent.
    const transitionAllowed = intent.status !== 'succeeded' &&
      (input.status === 'succeeded' || intent.status !== 'failed' || input.status === 'failed');
    if (transitionAllowed) {
      this.db.prepare(`UPDATE payment_intents SET status=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).run(input.status, input.intentId);
      this.db.prepare(`UPDATE payment_attempts SET status=?,external_reference=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE intent_id=? AND status IN ('awaiting_user_action','returned','pending_provider')`).run(input.status, input.externalReference ?? null, input.intentId);
    }
    const customerId = (this.db.prepare('SELECT customer_id FROM payment_intents WHERE id=?').get(input.intentId) as { customer_id:string }).customer_id;
    const customer = this.db.prepare('SELECT user_id FROM customers WHERE id=? AND company_id=?').get(customerId, intent.company_id) as { user_id:string|null } | undefined;
    if (transitionAllowed && customer?.user_id) this.notifications.enqueue({ companyId: intent.company_id, recipientUserId: customer.user_id, type: `payment_intent_${input.status}`, entityType: 'payment_intent', entityId: input.intentId,
      titleAr: 'إشعار مزود دفع — بانتظار المطابقة', titleEn: 'Provider payment notice — reconciliation required', bodyAr: 'وصل إشعار من مزود الدفع؛ لا يثبت تحصيلاً محاسبياً قبل المطابقة.', bodyEn: 'Provider notice received; no accounting receipt is asserted before reconciliation.', actionPath: '/orders', dedupeKey: `payment-intent:${input.intentId}:${input.status}` }, `payment-intent:${input.intentId}:${input.status}`);
    return { accepted: true, duplicate: false, intentId: input.intentId, status: transitionAllowed ? input.status : intent.status, accountingPosting: 'pending_reconciliation' };
    });
  }

  private ownedIntent(userId: string, companyId: string, intentId: string) {
    const row = this.db.prepare(`SELECT p.id,p.company_id,p.invoice_id,p.method_id,p.amount_minor,p.currency,p.nonce,p.status,p.expires_at
      FROM payment_intents p JOIN orders o ON o.sales_invoice_id=p.invoice_id AND o.company_id=p.company_id
      WHERE p.id=? AND p.company_id=? AND o.user_id=?`).get(intentId, companyId, userId) as { id:string; company_id:string; invoice_id:string; method_id:string; amount_minor:number; currency:string; nonce:string; status:string; expires_at:string } | undefined;
    if (!row) throw new NotFoundException('Payment intent not found');
    return row;
  }
}
