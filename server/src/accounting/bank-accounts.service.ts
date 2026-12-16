import { readDestinationProfile } from './payment-destination-profile';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database.service';
import { AccountingService } from './accounting.service';

type BankAccountInput = { code: string; nameAr: string; nameEn: string; bankName: string; accountLast4: string };

@Injectable()
export class BankAccountsService {
  constructor(private readonly store: DatabaseService, private readonly accounting: AccountingService) {}
  private get db() { return this.store.database; }

  list(userId: string, companyId: string) {
    this.accounting.assertCompanyPermission(userId, companyId, 'accounting:read');
    return this.db.prepare(`SELECT b.id,b.bank_name,b.account_last4,b.is_active,b.created_at,
        a.id AS ledger_account_id,a.code,a.name_ar,a.name_en,a.currency_mode,
        COALESCE((SELECT group_concat(s.currency, ',') FROM account_currency_support s WHERE s.account_id=a.id AND s.company_id=a.company_id AND s.is_active=1),'') AS supported_currencies
      FROM bank_accounts b JOIN accounts a ON a.company_id=b.company_id AND a.id=b.ledger_account_id
      WHERE b.company_id=? ORDER BY b.is_active DESC,b.bank_name COLLATE NOCASE,a.code`)
      .all(companyId).map(row => { const profile=readDestinationProfile(this.db,companyId,'bank',String(row.id));return {...row, ...(profile ? {bank_name:profile.displayName,icon_url:profile.iconUrl,app_url:profile.appUrl,store_url:profile.storeUrl} : {})}; });
  }

  create(userId: string, companyId: string, input: BankAccountInput) {
    this.accounting.assertCompanyPermission(userId, companyId, 'companies:manage');
    const code = input.code.trim();
    const nameAr = input.nameAr.trim();
    const nameEn = input.nameEn.trim();
    const bankName = input.bankName.trim();
    const accountLast4 = input.accountLast4.trim();
    if (!/^[0-9A-Z_-]{2,20}$/.test(code) || nameAr.length < 2 || nameAr.length > 120
      || nameEn.length < 2 || nameEn.length > 120 || bankName.length < 2 || bankName.length > 120
      || !/^\d{4}$/.test(accountLast4)) {
      throw new BadRequestException('Valid account code, bilingual names, bank name and four trailing digits are required');
    }
    if (!this.db.prepare('SELECT id FROM companies WHERE id=?').get(companyId)) throw new NotFoundException('Company not found');
    const id = randomUUID();
    const ledgerAccountId = `bank-ledger:${id}`;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (this.db.prepare('SELECT id FROM accounts WHERE company_id=? AND code=?').get(companyId, code)) {
        throw new ConflictException('Account code is already in use');
      }
      const root = this.db.prepare(`SELECT id FROM accounts WHERE company_id=? AND system_key='assets' AND is_posting=0 AND is_active=1`)
        .get(companyId) as { id: string } | undefined;
      if (!root) throw new ConflictException('Company asset root account is not configured');
      this.db.prepare(`INSERT INTO accounts(id,company_id,code,name_ar,name_en,account_type,normal_balance,parent_account_id,system_key,is_posting,currency_mode)
        VALUES(?,?,?,?,?,'asset','debit',?,?,1,'multi')`)
        .run(ledgerAccountId, companyId, code, nameAr, nameEn, root.id, `bank:${id}`);
      this.db.prepare(`INSERT INTO bank_accounts(id,company_id,ledger_account_id,bank_name,account_last4,created_by)
        VALUES(?,?,?,?,?,?)`).run(id, companyId, ledgerAccountId, bankName, accountLast4, userId);
      const company = this.db.prepare('SELECT functional_currency FROM companies WHERE id=?').get(companyId) as { functional_currency:string|null } | undefined;
      if (company?.functional_currency) this.db.prepare('INSERT INTO account_currency_support(account_id,company_id,currency) VALUES(?,?,?)').run(ledgerAccountId, companyId, company.functional_currency);
      this.accounting.audit(userId, 'bank_account.created', 'bank_account', id, { companyId, code, bankName, accountLast4 });
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return this.db.prepare(`SELECT b.id,b.bank_name,b.account_last4,b.is_active,
      a.id AS ledger_account_id,a.code,a.name_ar,a.name_en FROM bank_accounts b
      JOIN accounts a ON a.company_id=b.company_id AND a.id=b.ledger_account_id WHERE b.id=?`).get(id);
  }

  setActive(userId: string, companyId: string, bankAccountId: string, active: boolean) {
    this.accounting.assertCompanyPermission(userId, companyId, 'companies:manage');
    if (typeof active !== 'boolean') throw new BadRequestException('isActive must be a boolean');
    const bank = this.db.prepare('SELECT id,ledger_account_id,is_active FROM bank_accounts WHERE id=? AND company_id=?')
      .get(bankAccountId, companyId) as { id: string; ledger_account_id: string; is_active: number } | undefined;
    if (!bank) throw new NotFoundException('Bank account not found');
    if (Boolean(bank.is_active) === active) return { id: bank.id, isActive: active };
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('UPDATE bank_accounts SET is_active=? WHERE id=? AND company_id=?').run(active ? 1 : 0, bank.id, companyId);
      this.db.prepare('UPDATE accounts SET is_active=? WHERE id=? AND company_id=?').run(active ? 1 : 0, bank.ledger_account_id, companyId);
      this.accounting.audit(userId, active ? 'bank_account.activated' : 'bank_account.deactivated', 'bank_account', bank.id, { companyId });
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return { id: bank.id, isActive: active };
  }
}
