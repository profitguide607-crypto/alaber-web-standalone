import { readDestinationProfile } from './payment-destination-profile';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database.service';
import { AccountingService } from './accounting.service';

type WalletInput = { code: string; nameAr: string; nameEn: string; providerName: string; accountLast4: string; currency: string };

@Injectable()
export class WalletAccountsService {
  constructor(private readonly store: DatabaseService, private readonly accounting: AccountingService) {}
  private get db() { return this.store.database; }
  list(userId: string, companyId: string) {
    this.accounting.assertCompanyPermission(userId, companyId, 'accounting:read');
    return this.db.prepare(`SELECT w.id,w.provider_name,w.account_last4,w.currency,w.is_active,w.created_at,
      a.id AS ledger_account_id,a.code,a.name_ar,a.name_en,a.currency_mode,
      COALESCE((SELECT group_concat(s.currency, ',') FROM account_currency_support s WHERE s.account_id=a.id AND s.company_id=a.company_id AND s.is_active=1),'') AS supported_currencies
      FROM wallet_accounts w JOIN accounts a ON a.company_id=w.company_id AND a.id=w.ledger_account_id
      WHERE w.company_id=? ORDER BY w.is_active DESC,w.provider_name COLLATE NOCASE,a.code`).all(companyId).map(row => { const profile=readDestinationProfile(this.db,companyId,'wallet',String(row.id));return {...row, ...(profile ? {provider_name:profile.displayName,icon_url:profile.iconUrl,app_url:profile.appUrl,store_url:profile.storeUrl} : {})}; });
  }
  create(userId: string, companyId: string, input: WalletInput) {
    this.accounting.assertCompanyPermission(userId, companyId, 'companies:manage');
    const code=input.code.trim(), nameAr=input.nameAr.trim(), nameEn=input.nameEn.trim(), provider=input.providerName.trim(), last4=input.accountLast4.trim(), currency=input.currency.trim();
    if(!/^[0-9A-Z_-]{2,20}$/.test(code)||nameAr.length<2||nameAr.length>120||nameEn.length<2||nameEn.length>120||provider.length<2||provider.length>120||!/^[0-9A-Z]{4,8}$/.test(last4)||!/^[A-Z]{3}$/.test(currency)) throw new BadRequestException('Valid wallet code, bilingual names, provider, suffix and currency are required');
    if(!this.db.prepare('SELECT id FROM companies WHERE id=?').get(companyId)) throw new NotFoundException('Company not found');
    const id=randomUUID(), ledgerAccountId=`wallet-ledger:${id}`;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if(this.db.prepare('SELECT id FROM accounts WHERE company_id=? AND code=?').get(companyId,code)) throw new ConflictException('Account code is already in use');
      const root=this.db.prepare(`SELECT id FROM accounts WHERE company_id=? AND system_key='assets' AND is_posting=0 AND is_active=1`).get(companyId) as {id:string}|undefined;
      if(!root) throw new ConflictException('Company asset root account is not configured');
      this.db.prepare(`INSERT INTO accounts(id,company_id,code,name_ar,name_en,account_type,normal_balance,parent_account_id,system_key,is_posting,currency_mode) VALUES(?,?,?,?,?,'asset','debit',?,?,1,'multi')`).run(ledgerAccountId,companyId,code,nameAr,nameEn,root.id,`wallet:${id}`);
      this.db.prepare(`INSERT INTO wallet_accounts(id,company_id,ledger_account_id,provider_name,account_last4,currency,created_by) VALUES(?,?,?,?,?,?,?)`).run(id,companyId,ledgerAccountId,provider,last4,currency,userId);
      this.db.prepare('INSERT INTO account_currency_support(account_id,company_id,currency) VALUES(?,?,?)').run(ledgerAccountId, companyId, currency);
      this.accounting.audit(userId,'wallet_account.created','wallet_account',id,{companyId,code,providerName:provider,accountLast4:last4,currency});
      this.db.exec('COMMIT');
    } catch(error) { this.db.exec('ROLLBACK'); throw error; }
    return this.db.prepare(`SELECT w.id,w.provider_name,w.account_last4,w.currency,w.is_active,a.id AS ledger_account_id,a.code,a.name_ar,a.name_en FROM wallet_accounts w JOIN accounts a ON a.company_id=w.company_id AND a.id=w.ledger_account_id WHERE w.id=?`).get(id);
  }
  setActive(userId:string,companyId:string,walletId:string,active:boolean) {
    this.accounting.assertCompanyPermission(userId,companyId,'companies:manage');
    if(typeof active!=='boolean') throw new BadRequestException('isActive must be a boolean');
    const wallet=this.db.prepare('SELECT id,ledger_account_id,is_active FROM wallet_accounts WHERE id=? AND company_id=?').get(walletId,companyId) as {id:string;ledger_account_id:string;is_active:number}|undefined;
    if(!wallet) throw new NotFoundException('Wallet account not found');
    if(Boolean(wallet.is_active)===active) return {id:wallet.id,isActive:active};
    this.db.exec('BEGIN IMMEDIATE');
    try { this.db.prepare('UPDATE wallet_accounts SET is_active=? WHERE id=? AND company_id=?').run(active?1:0,wallet.id,companyId); this.db.prepare('UPDATE accounts SET is_active=? WHERE id=? AND company_id=?').run(active?1:0,wallet.ledger_account_id,companyId); this.accounting.audit(userId,active?'wallet_account.activated':'wallet_account.deactivated','wallet_account',wallet.id,{companyId}); this.db.exec('COMMIT'); }
    catch(error) { this.db.exec('ROLLBACK'); throw error; }
    return {id:wallet.id,isActive:active};
  }
}
