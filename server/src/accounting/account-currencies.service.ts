import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database.service';
import { accountingTransaction } from './accounting-utils';
import { AccountingService } from './accounting.service';

@Injectable()
export class AccountCurrenciesService {
  constructor(private readonly store: DatabaseService, private readonly accounting: AccountingService) {}
  private get db() { return this.store.database; }
  list(userId: string, companyId: string, type: 'bank'|'wallet'|'ledger', id: string) {
    this.accounting.assertCompanyPermission(userId, companyId, 'accounting:read');
    const accountId = this.destinationAccount(companyId, type, id);
    return this.db.prepare(`SELECT s.currency,s.is_active,s.created_at,a.currency_mode FROM account_currency_support s JOIN accounts a ON a.id=s.account_id AND a.company_id=s.company_id WHERE s.company_id=? AND s.account_id=? ORDER BY s.currency`).all(companyId, accountId);
  }
  add(userId: string, companyId: string, type: 'bank'|'wallet'|'ledger', id: string, currency: string) {
    this.accounting.assertCompanyPermission(userId, companyId, 'companies:manage');
    const value = currency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(value)) throw new BadRequestException('A three-letter currency code is required');
    const accountId = this.destinationAccount(companyId, type, id);
    if(!this.db.prepare('SELECT 1 FROM currencies WHERE code=? AND is_active=1').get(value))throw new BadRequestException('Currency is not active');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if(this.db.prepare('SELECT 1 FROM account_currency_support WHERE account_id=? AND company_id=? AND currency=? AND is_active=1').get(accountId,companyId,value)) throw new ConflictException('Currency is already supported by this account');
      this.db.prepare(`UPDATE accounts SET currency_mode='multi' WHERE id=? AND company_id=?`).run(accountId, companyId);
      this.db.prepare(`INSERT INTO account_currency_support(account_id,company_id,currency,is_active) VALUES(?,?,?,1)
        ON CONFLICT(account_id,currency) DO UPDATE SET is_active=1`).run(accountId,companyId,value);
    this.accounting.audit(userId, 'account.currency_added', 'account', accountId, { companyId, type, destinationId: id, currency: value });
      this.db.exec('COMMIT');
    } catch(error){this.db.exec('ROLLBACK');throw error;}
    return { companyId, type, destinationId: id, accountId, currency: value, currencyMode: 'multi' };
  }
  remove(userId: string, companyId: string, type: 'bank'|'wallet'|'ledger', id: string, currency: string) {
    this.accounting.assertCompanyPermission(userId, companyId, 'companies:manage');
    const value = currency.trim().toUpperCase(), accountId = this.destinationAccount(companyId, type, id);
    if (!/^[A-Z]{3}$/.test(value)) throw new BadRequestException('A three-letter currency code is required');
    if(type==='ledger')throw new ConflictException('Ledger currency removal requires reviewed activity evidence');
    return accountingTransaction(this.db, () => {
    const method = this.db.prepare(`SELECT 1 FROM customer_payment_methods WHERE company_id=? AND currency=? AND ${type === 'bank' ? 'bank_account_id' : 'wallet_account_id'}=?`).get(companyId, value, id);
    if (method) throw new ConflictException('Currency is used by a payment method');
    const posted = this.db.prepare(`SELECT 1 FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id WHERE l.company_id=? AND l.account_id=? AND e.currency=? AND e.status='posted' LIMIT 1`).get(companyId, accountId, value);
    if (posted) throw new ConflictException('Currency has posted journal activity and cannot be removed');
    // Journals are denominated in functional currency: foreign tender activity
    // must be checked independently, including disabled/removed payment methods.
    const tender = this.db.prepare(`SELECT 1 FROM payment_receipts p
      WHERE p.company_id=? AND COALESCE(p.tender_currency,p.currency)=?
      AND ${type === 'bank' ? 'p.bank_account_id' : 'p.wallet_account_id'}=? LIMIT 1`).get(companyId,value,id);
    if(tender)throw new ConflictException('Currency has historical tender activity; reconciliation is required before removal');
    const result = this.db.prepare('DELETE FROM account_currency_support WHERE account_id=? AND company_id=? AND currency=?').run(accountId, companyId, value);
    if (!Number(result.changes)) throw new NotFoundException('Currency is not supported by this account');
    this.accounting.audit(userId, 'account.currency_removed', 'account', accountId, { companyId, type, destinationId: id, currency: value });
    return { companyId, type, destinationId: id, currency: value, removed: true };
    });
  }
  private destinationAccount(companyId: string, type: 'bank'|'wallet'|'ledger', id: string) {
    if(type==='ledger'){const row=this.db.prepare('SELECT id FROM accounts WHERE id=? AND company_id=? AND is_active=1 AND is_posting=1').get(id,companyId);if(!row)throw new NotFoundException('Active posting account not found');return id;}
    const table = type === 'bank' ? 'bank_accounts' : 'wallet_accounts';
    const row = this.db.prepare(`SELECT ledger_account_id FROM ${table} WHERE id=? AND company_id=?`).get(id, companyId) as { ledger_account_id:string } | undefined;
    if (!row) throw new NotFoundException(type === 'bank' ? 'Bank account not found' : 'Wallet account not found');
    return row.ledger_account_id;
  }
}
