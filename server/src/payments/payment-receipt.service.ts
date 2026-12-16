import { receiptPolicy, receiptAccount } from '../accounting/receipt-accounting';
import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AccountingService } from '../accounting/accounting.service';
import { DatabaseService } from '../database.service';

@Injectable()
export class PaymentReceiptService {
  constructor(private readonly store: DatabaseService, private readonly accounting: AccountingService) {}
  private get db() { return this.store.database; }

  /** Must be called inside the caller's BEGIN IMMEDIATE transaction. */
  recordWithinOpenTransaction(userId: string, companyId: string, input: {
    invoiceId: string; amountMinor: number; currency: string; method: string; bankAccountId?: string; walletAccountId?: string; idempotencyKey: string;
  }) {
    this.accounting.assertCompanyPermission(userId, companyId, 'payments:write');
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0 || input.idempotencyKey.length < 16 || input.idempotencyKey.length > 128)
      throw new BadRequestException('Positive amount and a 16–128 character idempotency key are required');
    const invoice = this.db.prepare(`SELECT id,order_id,customer_id,warehouse_id,currency,total_minor,paid_minor,status FROM sales_invoices
      WHERE id=? AND company_id=?`).get(input.invoiceId, companyId) as
      { id: string; order_id:string; customer_id: string; warehouse_id: string; currency: string; total_minor: number; paid_minor: number; status: string } | undefined;
    if(!invoice)throw new NotFoundException('Company invoice not found');
    this.accounting.assertWarehouseCostCenterAccess(userId,companyId,invoice.warehouse_id);
    const old = this.db.prepare(`SELECT id,invoice_id,amount_minor,method,currency,bank_account_id,wallet_account_id FROM payment_receipts
      WHERE company_id=? AND idempotency_key=?`).get(companyId, input.idempotencyKey) as
      { id: string; invoice_id: string; amount_minor: number; method: string; currency: string; bank_account_id: string | null; wallet_account_id: string | null } | undefined;
    if (old) {
      if (old.invoice_id !== input.invoiceId || old.amount_minor !== input.amountMinor || old.currency !== input.currency
        || old.method !== input.method || old.bank_account_id !== (input.bankAccountId ?? null) || old.wallet_account_id !== (input.walletAccountId ?? null))
        throw new ConflictException('Idempotency key reused with different payment details');
      return this.db.prepare('SELECT * FROM payment_receipts WHERE id=?').get(old.id);
    }
    if (!invoice || !['issued', 'partially_paid'].includes(invoice.status)) throw new NotFoundException('Open invoice not found');
    const due=(this.db.prepare('SELECT outstanding_minor FROM invoice_aftercare_balances WHERE invoice_id=?').get(invoice.id) as {outstanding_minor:number}).outstanding_minor;
    if (invoice.currency !== input.currency || due !== input.amountMinor)
      throw new ConflictException('Receipt must equal the full outstanding invoice balance in its currency');
    const customer = this.db.prepare('SELECT receivable_account_id FROM customers WHERE id=? AND company_id=?')
      .get(invoice.customer_id, companyId) as { receivable_account_id: string } | undefined;
    const destination = input.bankAccountId
      ? this.db.prepare(`SELECT b.ledger_account_id FROM bank_accounts b JOIN accounts a
      ON a.id=b.ledger_account_id AND a.company_id=b.company_id
      WHERE b.id=? AND b.company_id=? AND b.is_active=1 AND a.account_type='asset' AND a.is_posting=1 AND a.is_active=1`)
      .get(input.bankAccountId, companyId) as { ledger_account_id: string } | undefined
      : this.db.prepare(`SELECT w.ledger_account_id FROM wallet_accounts w JOIN accounts a
      ON a.id=w.ledger_account_id AND a.company_id=w.company_id
      WHERE w.id=? AND w.company_id=? AND w.is_active=1 AND a.account_type='asset' AND a.is_posting=1 AND a.is_active=1`)
      .get(input.walletAccountId!, companyId) as { ledger_account_id: string } | undefined;
    if (!customer) throw new NotFoundException('Invoice customer account not found');
    if (!destination) throw new ConflictException('Select an active bank or wallet account belonging to this company');
    const costCenterId = (this.db.prepare('SELECT cost_center_id FROM warehouses WHERE id=? AND company_id=?')
      .get(invoice.warehouse_id, companyId) as { cost_center_id: string | null } | undefined)?.cost_center_id ?? undefined;
    const policy=receiptPolicy(this.db,invoice.order_id);
    const credit=policy&&!policy.recognized_at?receiptAccount(this.db,companyId,'customer_advances'):customer.receivable_account_id;
    const journal = this.accounting.postEntryInTransaction(companyId, userId, {
      currency: invoice.currency, description: `تحصيل فاتورة ${input.invoiceId}`,
      lines: [
        { accountId: destination.ledger_account_id, debitMinor: input.amountMinor, costCenterId },
        { accountId: credit, creditMinor: input.amountMinor, costCenterId },
      ],
    }, { type: 'payment_receipt', id: input.idempotencyKey });
    const receiptId = randomUUID();
    const number = this.accounting.nextNumber(companyId, 'receipt', new Date().toISOString().slice(0, 7), 'RC');
    this.db.prepare(`INSERT INTO payment_receipts(id,company_id,invoice_id,customer_id,receipt_number,method,currency,amount_minor,journal_entry_id,
      idempotency_key,received_by,tender_currency,tender_amount_minor,conversion_rate_numerator,conversion_rate_denominator,fx_effective_at,bank_account_id,wallet_account_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(receiptId, companyId, invoice.id, invoice.customer_id, number, input.method, invoice.currency,
      input.amountMinor, journal.id, input.idempotencyKey, userId, invoice.currency, input.amountMinor, 1, 1,
      new Date().toISOString(), input.bankAccountId ?? null, input.walletAccountId ?? null);
    this.db.prepare('UPDATE sales_invoices SET paid_minor=?,status=? WHERE id=? AND company_id=?')
      .run(invoice.paid_minor+input.amountMinor,invoice.paid_minor+input.amountMinor===invoice.total_minor?'paid':'partially_paid',invoice.id,companyId);
    this.accounting.audit(userId, 'payment.received', 'payment_receipt', receiptId, {
      invoiceId: invoice.id, amountMinor: input.amountMinor, currency: invoice.currency, bankAccountId: input.bankAccountId, walletAccountId: input.walletAccountId,
      tenderAmountMinor: input.amountMinor, tenderCurrency: invoice.currency, conversionRate: [1, 1],
    });
    return this.db.prepare('SELECT * FROM payment_receipts WHERE id=?').get(receiptId);
  }
}
