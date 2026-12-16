import { readDestinationProfile, publicDestinationProfile } from '../accounting/payment-destination-profile';
import { randomUUID } from 'node:crypto';
import { readPaymentProofLinks } from './payment-proof-readback';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { AccountingService } from '../accounting/accounting.service';
import { DatabaseService } from '../database.service';
import { CreatePaymentMethodDto, ReviewPaymentProofDto } from './payments.dto';
import { PaymentReceiptService } from './payment-receipt.service';
import { NotificationsService } from '../notifications/notifications.service';
import { logError } from '../common/privacy-logger';

@Injectable()
export class PaymentsService implements OnModuleInit, OnModuleDestroy {
  private purgeTimer?: NodeJS.Timeout;

  constructor(private readonly store: DatabaseService, private readonly accounting: AccountingService,
    private readonly receipts: PaymentReceiptService = new PaymentReceiptService(store, accounting),
    private readonly notifications: NotificationsService = new NotificationsService(store)) {}
  private get db() { return this.store.database; }

  onModuleInit() {
    try { this.purgeExpiredProofs(); }
    catch { logError('Initial expired payment proof purge failed'); }
    this.purgeTimer = setInterval(() => {
      try { this.purgeExpiredProofs(); }
      catch { logError('Scheduled expired payment proof purge failed'); }
    }, 60 * 60 * 1000);
    this.purgeTimer.unref();
  }

  onModuleDestroy() {
    if (this.purgeTimer) clearInterval(this.purgeTimer);
  }

  retention(userId: string, companyId: string, days: number) {
    this.accounting.assertCompanyPermission(userId, companyId, 'companies:manage');
    if (!Number.isSafeInteger(days) || days <= 0) throw new BadRequestException('Positive retention days are required');
    this.db.prepare(`INSERT INTO company_payment_settings(company_id,retention_days,updated_by) VALUES(?,?,?)
      ON CONFLICT(company_id) DO UPDATE SET retention_days=excluded.retention_days,updated_by=excluded.updated_by,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
      .run(companyId, days, userId);
    this.accounting.audit(userId, 'payment.retention_configured', 'company', companyId, { retentionDays: days });
    return { companyId, retentionDays: days, configured: true };
  }

  createMethod(userId: string, companyId: string, input: CreatePaymentMethodDto) {
    this.accounting.assertCompanyPermission(userId, companyId, 'companies:manage');
    if (input.bankAccountId && input.walletAccountId) throw new BadRequestException('A payment method can select only one destination');
    if (input.bankAccountId && !this.db.prepare('SELECT 1 FROM bank_accounts WHERE id=? AND company_id=?').get(input.bankAccountId, companyId)) throw new NotFoundException('Company bank account not found');
    if (input.walletAccountId && !this.db.prepare('SELECT 1 FROM wallet_accounts WHERE id=? AND company_id=?').get(input.walletAccountId, companyId)) throw new NotFoundException('Company wallet account not found');
    const id = randomUUID();
    this.db.prepare(`INSERT INTO customer_payment_methods(id,company_id,transfer_type,public_label,public_instructions,currency,bank_account_id,wallet_account_id,created_by)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(id, companyId, input.transferType, input.publicLabel.trim(), input.publicInstructions.trim(), input.currency,
      input.bankAccountId ?? null, input.walletAccountId ?? null, userId);
    this.accounting.audit(userId, 'payment.method_created', 'customer_payment_method', id, { companyId, transferType: input.transferType, currency: input.currency });
    return { id, companyId, transferType: input.transferType, publicLabel: input.publicLabel.trim(), publicInstructions: input.publicInstructions.trim(),
      currency: input.currency, bankAccountId: input.bankAccountId ?? null, walletAccountId: input.walletAccountId ?? null, isActive: false };
  }

  setMethodStatus(userId: string, companyId: string, methodId: string, isActive: boolean) {
    this.accounting.assertCompanyPermission(userId, companyId, 'companies:manage');
    return this.transaction(() => {
      const method = this.db.prepare('SELECT id,transfer_type,currency,bank_account_id,wallet_account_id FROM customer_payment_methods WHERE id=? AND company_id=?')
        .get(methodId, companyId) as { id: string; transfer_type: string; currency: string; bank_account_id: string | null; wallet_account_id: string | null } | undefined;
      if (!method) throw new NotFoundException('Payment method not found');
      if (isActive) {
        const config = this.db.prepare('SELECT retention_days FROM company_payment_settings WHERE company_id=?').get(companyId) as { retention_days: number | null } | undefined;
        if (!config?.retention_days || config.retention_days <= 0) throw new ConflictException('Payment proof retention is not configured');
        const bank = method.bank_account_id && this.db.prepare(`SELECT 1 FROM bank_accounts b JOIN accounts a ON a.id=b.ledger_account_id AND a.company_id=b.company_id
          WHERE b.id=? AND b.company_id=? AND b.is_active=1 AND a.account_type='asset' AND a.is_posting=1 AND a.is_active=1`)
          .get(method.bank_account_id, companyId);
        const wallet = method.wallet_account_id && this.db.prepare(`SELECT 1 FROM wallet_accounts w JOIN accounts a ON a.id=w.ledger_account_id AND a.company_id=w.company_id
          WHERE w.id=? AND w.company_id=? AND w.is_active=1 AND a.account_type='asset' AND a.is_posting=1 AND a.is_active=1`).get(method.wallet_account_id, companyId);
        if (!bank && !wallet) throw new ConflictException('An active company bank or wallet account is required before enabling this method');
        const supported = (method.bank_account_id && this.db.prepare(`SELECT 1 FROM bank_accounts b JOIN account_currency_support s ON s.account_id=b.ledger_account_id AND s.company_id=b.company_id AND s.currency=? AND s.is_active=1 WHERE b.id=? AND b.company_id=?`).get(method.currency, method.bank_account_id, companyId))
          || (method.wallet_account_id && this.db.prepare(`SELECT 1 FROM wallet_accounts w JOIN account_currency_support s ON s.account_id=w.ledger_account_id AND s.company_id=w.company_id AND s.currency=? AND s.is_active=1 WHERE w.id=? AND w.company_id=?`).get(method.currency, method.wallet_account_id, companyId));
        const currencyRows = method.bank_account_id
          ? this.db.prepare('SELECT count(*) AS n FROM bank_accounts b JOIN account_currency_support s ON s.account_id=b.ledger_account_id AND s.company_id=b.company_id WHERE b.id=? AND b.company_id=?').get(method.bank_account_id, companyId) as { n:number }
          : method.wallet_account_id
            ? this.db.prepare('SELECT count(*) AS n FROM wallet_accounts w JOIN account_currency_support s ON s.account_id=w.ledger_account_id AND s.company_id=w.company_id WHERE w.id=? AND w.company_id=?').get(method.wallet_account_id, companyId) as { n:number }
            : { n: 0 };
        if (!supported && currencyRows.n > 0) throw new ConflictException('The destination does not support the payment method currency');
      }
      this.db.prepare('UPDATE customer_payment_methods SET is_active=? WHERE id=? AND company_id=?').run(isActive ? 1 : 0, methodId, companyId);
      this.accounting.audit(userId, 'payment.method_status_changed', 'customer_payment_method', methodId, { companyId, isActive });
      return { companyId, methodId, isActive };
    });
  }

  adminMethods(userId: string, companyId: string) {
    this.accounting.assertCompanyPermission(userId, companyId, 'companies:manage');
    return this.db.prepare(`SELECT m.id,m.transfer_type,m.public_label,m.public_instructions,m.currency,m.is_active,
      m.bank_account_id,m.wallet_account_id,b.bank_name,w.provider_name,
      COALESCE(b.account_last4,w.account_last4) AS destination_last4
      FROM customer_payment_methods m
      LEFT JOIN bank_accounts b ON b.id=m.bank_account_id AND b.company_id=m.company_id
      LEFT JOIN wallet_accounts w ON w.id=m.wallet_account_id AND w.company_id=m.company_id
      WHERE m.company_id=? ORDER BY m.is_active DESC,m.public_label,m.id`).all(companyId);
  }

  publicMethods(userId: string, companyId: string) {
    const company = this.db.prepare(`SELECT c.id FROM companies c JOIN user_company_access a ON a.company_id=c.id AND a.user_id=?
      JOIN user_company_roles ur ON ur.user_id=a.user_id AND ur.company_id=c.id JOIN roles r ON r.id=ur.role_id AND r.code='customer'
      WHERE c.id=? AND c.is_active=1`).get(userId, companyId);
    if (!company) throw new NotFoundException('Company payment options not found');
    const settings = this.db.prepare('SELECT retention_days FROM company_payment_settings WHERE company_id=?').get(companyId) as { retention_days: number | null } | undefined;
    const configured = !!settings?.retention_days && settings.retention_days > 0;
    const methods = configured ? this.db.prepare(`SELECT m.id,m.transfer_type,m.public_label,m.public_instructions,m.currency,m.bank_account_id,m.wallet_account_id,b.bank_name,w.provider_name
      FROM customer_payment_methods m
      LEFT JOIN bank_accounts b ON b.id=m.bank_account_id AND b.company_id=m.company_id AND b.is_active=1
      LEFT JOIN wallet_accounts w ON w.id=m.wallet_account_id AND w.company_id=m.company_id AND w.is_active=1
      LEFT JOIN accounts ba ON ba.id=b.ledger_account_id AND ba.company_id=b.company_id AND ba.account_type='asset' AND ba.is_posting=1 AND ba.is_active=1
      LEFT JOIN accounts wa ON wa.id=w.ledger_account_id AND wa.company_id=w.company_id AND wa.account_type='asset' AND wa.is_posting=1 AND wa.is_active=1
      WHERE m.company_id=? AND m.is_active=1 AND ((m.transfer_type='bank_transfer' AND ba.id IS NOT NULL) OR (m.transfer_type='wallet_transfer' AND (wa.id IS NOT NULL OR ba.id IS NOT NULL))) ORDER BY m.public_label,m.id`).all(companyId) : [];
    return { companyId, retentionConfigured: configured, retentionDays: configured ? settings!.retention_days : null, methods: methods.map(row => {
      const kind=row.bank_account_id ? 'bank' : 'wallet', id=String(row.bank_account_id ?? row.wallet_account_id);
      const p=readDestinationProfile(this.db,companyId,kind,id);
      return {id:row.id,transfer_type:row.transfer_type,public_label:row.public_label,public_instructions:row.public_instructions,currency:row.currency,
        destination_name:row.bank_name ?? row.provider_name ?? '', ...publicDestinationProfile(p,String(row.public_instructions ?? ''))};
    }) };
  }

  submitProof(userId: string, companyId: string, invoiceId: string, methodId: string, rawReference: string) {
    const reference = rawReference.trim();
    if (reference.length < 2 || reference.length > 160) throw new BadRequestException('A transfer reference is required');
    return this.transaction(() => {
      const membership = this.db.prepare(`SELECT 1 FROM companies c JOIN user_company_access a ON a.company_id=c.id AND a.user_id=?
        JOIN user_company_roles ur ON ur.user_id=a.user_id AND ur.company_id=a.company_id
        JOIN roles r ON r.id=ur.role_id AND r.code='customer' WHERE c.id=? AND c.is_active=1`).get(userId, companyId);
      if (!membership) throw new NotFoundException('Company payment options not found');
      const settings = this.db.prepare('SELECT retention_days FROM company_payment_settings WHERE company_id=?').get(companyId) as { retention_days: number | null } | undefined;
      if (!settings?.retention_days || settings.retention_days <= 0) throw new ConflictException('Payment proof retention is not configured');
      const invoice = this.db.prepare(`SELECT i.id,i.company_id,i.customer_id,i.currency,i.total_minor,i.paid_minor,i.status,o.user_id
        FROM sales_invoices i JOIN orders o ON o.id=i.order_id AND o.sales_invoice_id=i.id AND o.company_id=i.company_id
        JOIN customers c ON c.id=i.customer_id AND c.company_id=i.company_id AND c.user_id=o.user_id
        JOIN user_company_access a ON a.company_id=i.company_id AND a.user_id=o.user_id
        JOIN user_company_roles ur ON ur.user_id=a.user_id AND ur.company_id=a.company_id
        JOIN roles r ON r.id=ur.role_id AND r.code='customer'
        WHERE i.id=? AND i.company_id=? AND o.user_id=?`).get(invoiceId, companyId, userId) as
        { id: string; company_id: string; customer_id: string; currency: string; total_minor: number; paid_minor: number; status: string; user_id: string } | undefined;
      if (!invoice) throw new NotFoundException('Owned company invoice not found');
      if (!['issued', 'partially_paid'].includes(invoice.status)) throw new ConflictException('Invoice is not open for payment proof');
      const amount = invoice.total_minor - invoice.paid_minor;
      if (!Number.isSafeInteger(amount) || amount <= 0) throw new ConflictException('Invoice has no outstanding balance');
      const method = this.db.prepare(`SELECT m.id,m.currency FROM customer_payment_methods m
        LEFT JOIN bank_accounts b ON b.id=m.bank_account_id AND b.company_id=m.company_id AND b.is_active=1
        LEFT JOIN wallet_accounts w ON w.id=m.wallet_account_id AND w.company_id=m.company_id AND w.is_active=1
        LEFT JOIN accounts ba ON ba.id=b.ledger_account_id AND ba.company_id=b.company_id AND ba.account_type='asset' AND ba.is_posting=1 AND ba.is_active=1
        LEFT JOIN accounts wa ON wa.id=w.ledger_account_id AND wa.company_id=w.company_id AND wa.account_type='asset' AND wa.is_posting=1 AND wa.is_active=1
        WHERE m.id=? AND m.company_id=? AND m.is_active=1 AND ((m.transfer_type='bank_transfer' AND ba.id IS NOT NULL) OR (m.transfer_type='wallet_transfer' AND (wa.id IS NOT NULL OR ba.id IS NOT NULL)))`).get(methodId, companyId) as { id: string; currency: string } | undefined;
      if (!method) throw new NotFoundException('Active company payment method not found');
      if (method.currency !== invoice.currency) throw new ConflictException('Payment method currency must match the invoice currency');
      if (this.db.prepare(`SELECT 1 FROM customer_payment_proofs WHERE company_id=? AND invoice_id=? AND status='pending'`).get(companyId, invoiceId))
        throw new ConflictException('A pending proof already exists for this invoice balance');
      if (this.db.prepare('SELECT 1 FROM customer_payment_proofs WHERE company_id=? AND method_id=? AND reference=?').get(companyId, methodId, reference))
        throw new ConflictException('This transfer reference has already been submitted');
      const id = randomUUID();
      this.db.prepare(`INSERT INTO customer_payment_proofs(id,company_id,invoice_id,customer_id,method_id,submitted_by,reference,amount_minor,currency,expires_at)
        VALUES(?,?,?,?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now','+'||?||' days'))`)
        .run(id, companyId, invoiceId, invoice.customer_id, methodId, userId, reference, amount, invoice.currency, settings.retention_days);
      this.accounting.audit(userId, 'payment.proof_submitted', 'customer_payment_proof', id, { companyId, invoiceId, amountMinor: amount, currency: invoice.currency });
      this.notifications.enqueueForPermission({ companyId, type: 'payment_proof_submitted', entityType: 'customer_payment_proof', entityId: id,
        titleAr: 'إثبات دفع جديد', titleEn: 'New payment proof', bodyAr: `تم تقديم إثبات دفع للفاتورة ${invoiceId}`,
        bodyEn: `A payment proof was submitted for invoice ${invoiceId}`, actionPath: `/admin/payments/proofs/${id}`, dedupeKey: `payment-proof:${id}` }, 'payments:write', `payment-proof-submitted:${id}`);
      return { id, companyId, invoiceId, methodId, reference, amountMinor: amount, currency: invoice.currency, status: 'pending' };
    });
  }

  listProofs(userId: string, companyId: string, status?: string) {
    this.accounting.assertCompanyPermission(userId, companyId, 'payments:write');
    return this.db.prepare(`SELECT p.id,p.invoice_id,p.customer_id,p.method_id,p.submitted_by,p.reference,p.amount_minor,p.currency,
      p.status,p.receipt_id,p.reviewed_by,p.review_reason,p.submitted_at,p.reviewed_at,m.transfer_type,m.public_label,
      m.bank_account_id AS destination_bank_id,m.wallet_account_id AS destination_wallet_id,
      CASE WHEN a.id IS NULL THEN '' ELSE a.code||' · '||a.name_ar END AS destination_account
      FROM customer_payment_proofs p JOIN customer_payment_methods m ON m.id=p.method_id AND m.company_id=p.company_id
      LEFT JOIN bank_accounts b ON b.id=m.bank_account_id AND b.company_id=m.company_id
      LEFT JOIN wallet_accounts w ON w.id=m.wallet_account_id AND w.company_id=m.company_id
      LEFT JOIN accounts a ON a.id=COALESCE(b.ledger_account_id,w.ledger_account_id) AND a.company_id=m.company_id
      WHERE p.company_id=? AND (? IS NULL OR p.status=?) ORDER BY p.submitted_at DESC,p.id LIMIT 200`).all(companyId, status ?? null, status ?? null);
  }

  customerProofs(userId: string, companyId: string, invoiceId: string) {
    const member = this.db.prepare(`SELECT 1 FROM companies c JOIN user_company_access a ON a.company_id=c.id AND a.user_id=?
      JOIN user_company_roles ur ON ur.user_id=a.user_id AND ur.company_id=a.company_id
      JOIN roles r ON r.id=ur.role_id AND r.code='customer' WHERE c.id=? AND c.is_active=1`).get(userId, companyId);
    if (!member) throw new NotFoundException('Company payment options not found');
    return this.db.prepare(`SELECT p.id,p.invoice_id,p.method_id,p.reference,p.amount_minor,p.currency,p.status,
      p.review_reason,p.submitted_at,p.reviewed_at,m.public_label,m.transfer_type
      FROM customer_payment_proofs p JOIN customer_payment_methods m ON m.id=p.method_id AND m.company_id=p.company_id
      JOIN sales_invoices i ON i.id=p.invoice_id AND i.company_id=p.company_id
      JOIN orders o ON o.id=i.order_id AND o.sales_invoice_id=i.id AND o.company_id=i.company_id
      WHERE p.company_id=? AND p.invoice_id=? AND o.user_id=?
      ORDER BY p.submitted_at DESC,p.id LIMIT 100`).all(companyId, invoiceId, userId);
  }

  proofReadback(userId: string, companyId: string, proofId: string) {
    this.accounting.assertCompanyPermission(userId, companyId, 'payments:write');
    const row = readPaymentProofLinks(this.db, companyId, proofId);
    if (!row) throw new NotFoundException('Payment proof not found');
    return row;
  }

  review(userId: string, companyId: string, proofId: string, input: ReviewPaymentProofDto) {
    this.accounting.assertCompanyPermission(userId, companyId, 'payments:write');
    const reason = input.reason?.trim();
    if (input.decision === 'rejected' && (!reason || reason.length < 2)) throw new BadRequestException('A rejection reason is required');
    return this.transaction(() => {
      const proof = this.db.prepare(`SELECT id,invoice_id,method_id,submitted_by,amount_minor,currency,status,receipt_id,expires_at
        FROM customer_payment_proofs WHERE id=? AND company_id=?`).get(proofId, companyId) as
        { id: string; invoice_id: string; method_id: string; submitted_by: string; amount_minor: number; currency: string; status: string; receipt_id: string | null; expires_at: string } | undefined;
      if (!proof) throw new NotFoundException('Payment proof not found');
      if (proof.submitted_by === userId) throw new ForbiddenException('A payment proof cannot be reviewed by its submitter');
      if (input.decision === 'accepted') {
        if(proof.status!=='accepted') {
          if(input.verifiedReceived!==true||!input.receivedReference?.trim()||input.receivedReference.trim().length<3)
            throw new BadRequestException('Actual company statement verification and receiving reference are required; a screenshot is not payment');
          const method=this.db.prepare('SELECT bank_account_id,wallet_account_id FROM customer_payment_methods WHERE id=? AND company_id=?').get(proof.method_id,companyId) as {bank_account_id:string|null;wallet_account_id:string|null}|undefined;
          if(!method) throw new ConflictException('Payment destination not found');
          const duplicate=this.db.prepare(`SELECT 1 FROM customer_payment_proofs p JOIN customer_payment_methods m ON m.id=p.method_id AND m.company_id=p.company_id
            WHERE p.company_id=? AND p.id<>? AND p.status='accepted' AND p.review_reason=?
            AND COALESCE(m.bank_account_id,'')=? AND COALESCE(m.wallet_account_id,'')=?`).get(companyId,proof.id,`Receiving statement: ${input.receivedReference.trim()}`,method.bank_account_id??'',method.wallet_account_id??'');
          if(duplicate) throw new ConflictException('Receiving statement reference already allocated');
        }
        const receivedReference = input.receivedReference?.trim();
        const receipt=this.acceptProofWithinTransaction(userId, companyId, proof, receivedReference);
        if(proof.status!=='accepted') {
          this.accounting.audit(userId,'payment.arrival_verified','customer_payment_proof',proof.id,{receivedReference:input.receivedReference!.trim(),source:'manual_company_statement_v1'});
        }
        return receipt;
      }
      if (proof.status !== 'pending') throw new ConflictException('Only pending proofs can be reviewed');
      const result = this.db.prepare(`UPDATE customer_payment_proofs SET status='rejected',reviewed_by=?,reviewed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),review_reason=?
        WHERE id=? AND company_id=? AND status='pending'`).run(userId, reason!, proofId, companyId);
      if (Number(result.changes) !== 1) throw new ConflictException('Payment proof review state changed');
      this.accounting.audit(userId, 'payment.proof_rejected', 'customer_payment_proof', proofId, { companyId, reason });
      this.notifications.enqueue({ companyId, recipientUserId: proof.submitted_by, type: 'payment_proof_rejected', entityType: 'customer_payment_proof', entityId: proofId,
        titleAr: 'تم رفض إثبات الدفع', titleEn: 'Payment proof rejected', bodyAr: reason!, bodyEn: reason!, actionPath: `/orders/${proof.invoice_id}`,
        dedupeKey: `payment-proof:${proofId}:rejected` }, `payment-proof-rejected:${proofId}`);
      return { proofId, companyId, status: 'rejected', reason };
    });
  }

  /** Redacts proof audit identities, then deletes only expired proof rows; safe to repeat. */
  purgeExpiredProofs(): number {
    return this.transaction(() => {
      this.db.prepare(`UPDATE audit_log SET actor_user_id=NULL,metadata_json='{"retention":"expired"}'
        WHERE entity_type='customer_payment_proof' AND EXISTS(SELECT 1 FROM customer_payment_proofs p
          WHERE p.id=audit_log.entity_id AND p.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).run();
      const result = this.db.prepare(`DELETE FROM customer_payment_proofs WHERE expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')`).run();
      return Number(result.changes);
    });
  }

  private acceptProofWithinTransaction(userId: string, companyId: string, proof: {
    id: string; invoice_id: string; method_id: string; submitted_by: string; amount_minor: number; currency: string;
    status: string; receipt_id: string | null; expires_at: string;
  }, receivedReference?: string) {
    if (proof.status === 'accepted') {
      if (!proof.receipt_id) throw new ConflictException('Accepted proof has no linked receipt');
      const receipt = this.db.prepare('SELECT * FROM payment_receipts WHERE id=? AND company_id=?').get(proof.receipt_id, companyId);
      if (!receipt) throw new ConflictException('Accepted proof receipt is missing');
      return receipt;
    }
    if (proof.status !== 'pending') throw new ConflictException('Only pending proofs can be accepted');
    if (proof.expires_at <= (this.db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS now").get() as { now: string }).now)
      throw new ConflictException('Payment proof retention has expired');
    const config = this.db.prepare('SELECT retention_days FROM company_payment_settings WHERE company_id=?').get(companyId) as { retention_days: number | null } | undefined;
    if (!config?.retention_days || config.retention_days <= 0) throw new ConflictException('Payment proof retention is not configured');
    const method = this.db.prepare(`SELECT m.transfer_type,m.bank_account_id,m.wallet_account_id FROM customer_payment_methods m
      LEFT JOIN bank_accounts b ON b.id=m.bank_account_id AND b.company_id=m.company_id AND b.is_active=1
      LEFT JOIN wallet_accounts w ON w.id=m.wallet_account_id AND w.company_id=m.company_id AND w.is_active=1
      LEFT JOIN accounts ba ON ba.id=b.ledger_account_id AND ba.company_id=b.company_id AND ba.account_type='asset' AND ba.is_posting=1 AND ba.is_active=1
      LEFT JOIN accounts wa ON wa.id=w.ledger_account_id AND wa.company_id=w.company_id AND wa.account_type='asset' AND wa.is_posting=1 AND wa.is_active=1
      WHERE m.id=? AND m.company_id=? AND m.is_active=1 AND m.currency=? AND ((m.transfer_type='bank_transfer' AND ba.id IS NOT NULL) OR (m.transfer_type='wallet_transfer' AND (wa.id IS NOT NULL OR ba.id IS NOT NULL)))`).get(proof.method_id, companyId, proof.currency) as
      { transfer_type: string; bank_account_id: string | null; wallet_account_id: string | null } | undefined;
    if (!method || (!method.bank_account_id && !method.wallet_account_id)) throw new ConflictException('Active company bank or wallet account is required to post this proof');
    const invoice = this.db.prepare('SELECT total_minor,paid_minor,currency,status FROM sales_invoices WHERE id=? AND company_id=?')
      .get(proof.invoice_id, companyId) as { total_minor: number; paid_minor: number; currency: string; status: string } | undefined;
    if (!invoice || !['issued', 'partially_paid'].includes(invoice.status) || invoice.currency !== proof.currency
      || invoice.total_minor - invoice.paid_minor !== proof.amount_minor)
      throw new ConflictException('Proof no longer equals the invoice outstanding balance');
    const receipt = this.receipts.recordWithinOpenTransaction(userId, companyId, { invoiceId: proof.invoice_id,
      amountMinor: proof.amount_minor, currency: proof.currency, method: method.transfer_type === 'bank_transfer' ? 'bank_transfer' : 'wallet_transfer',
      bankAccountId: method.bank_account_id ?? undefined, walletAccountId: method.wallet_account_id ?? undefined, idempotencyKey: `payment-proof:${proof.id}` }) as { id: string };
    const result = this.db.prepare(`UPDATE customer_payment_proofs SET status='accepted',receipt_id=?,reviewed_by=?,reviewed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),review_reason=?
      WHERE id=? AND company_id=? AND status='pending'`).run(receipt.id, userId, `Receiving statement: ${receivedReference}`, proof.id, companyId);
    if (Number(result.changes) !== 1) throw new ConflictException('Payment proof review state changed');
    this.accounting.audit(userId, 'payment.proof_accepted', 'customer_payment_proof', proof.id, { receiptId: receipt.id, invoiceId: proof.invoice_id });
    this.notifications.enqueue({ companyId, recipientUserId: proof.submitted_by, type: 'payment_proof_accepted', entityType: 'customer_payment_proof', entityId: proof.id,
      titleAr: 'تم قبول إثبات الدفع', titleEn: 'Payment proof accepted', bodyAr: `تم قبول إثبات الدفع وربطه بالإيصال ${receipt.id}`,
      bodyEn: `Your payment proof was accepted and linked to receipt ${receipt.id}`, actionPath: `/orders/${proof.invoice_id}`, dedupeKey: `payment-proof:${proof.id}:accepted` }, `payment-proof-accepted:${proof.id}`);
    return receipt;
  }

  private transaction<T>(operation: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const value = operation(); this.db.exec('COMMIT'); return value; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
}
