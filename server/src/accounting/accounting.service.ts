import { receiptAccount, receiptPolicy } from './receipt-accounting';
import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { DatabaseService } from '../database.service';
import { CurrencyService } from './currency.service';
import { CostCenterService } from './cost-centers.service';
import { NotificationsService } from '../notifications/notifications.service';
import { accountingDateRange, accountingPage, accountingTransaction } from './accounting-utils';
import { listCompanyUsers } from './company-users-query';

export type JournalLineInput = { accountId: string; debitMinor?: number; creditMinor?: number; description?: string; costCenterId?:string };
export type JournalInput = { currency: string; occurredAt?: string; description: string; lines: JournalLineInput[] };
@Injectable()
export class AccountingService {
  private readonly currency:CurrencyService;
  private readonly costCenters:CostCenterService;
  constructor(private readonly store: DatabaseService,@Optional() currency?:CurrencyService,@Optional() costCenters?:CostCenterService,@Optional() private readonly notifications?:NotificationsService) {
    this.currency=currency??new CurrencyService(store);
    this.costCenters=costCenters??new CostCenterService(store);
  }
  private get db() { return this.store.database; }

  companies(userId: string) {
    return this.db.prepare(`SELECT c.id,c.code,c.name_ar,c.name_en,c.functional_currency,c.logo_url,c.address_line,c.city,c.country_code
      FROM companies c JOIN user_company_access a ON a.company_id=c.id AND a.user_id=?
      JOIN users u ON u.id=a.user_id AND u.status='active' WHERE c.is_active=1 ORDER BY c.code`).all(userId);
  }
  companyProfile(userId:string,companyId:string) {
    this.assertCompanyPermission(userId,companyId,'companies:manage');
    const row=this.db.prepare(`SELECT id,code,name_ar,name_en,functional_currency,logo_url,address_line,city,country_code
      FROM companies WHERE id=? AND is_active=1`).get(companyId);
    if(!row) throw new NotFoundException('Company not found');
    return row;
  }
  updateCompanyProfile(userId:string,companyId:string,input:{nameAr:string;nameEn:string;logoUrl?:string;addressLine?:string;city?:string;countryCode?:string}) {
    return accountingTransaction(this.db, () => {
      this.assertCompanyPermission(userId,companyId,'companies:manage');
      if(input.nameAr.trim().length<2||input.nameEn.trim().length<2) throw new BadRequestException('Company names are required');
      const result=this.db.prepare(`UPDATE companies SET name_ar=?,name_en=?,logo_url=?,address_line=?,city=?,country_code=?
        WHERE id=? AND is_active=1`).run(input.nameAr.trim(),input.nameEn.trim(),input.logoUrl?.trim()||null,input.addressLine?.trim()||null,input.city?.trim()||null,input.countryCode?.toUpperCase()||null,companyId);
      if(!Number(result.changes)) throw new NotFoundException('Company not found');
      this.audit(userId,'company.profile_updated','company',companyId,{fields:['nameAr','nameEn','logoUrl','addressLine','city','countryCode']});
      return this.companyProfile(userId,companyId);
    });
  }
  assertGlobalPermission(userId:string,permission:string) {
    const row=this.db.prepare(`SELECT count(DISTINCT c.id) AS total,
      count(DISTINCT CASE WHEN p.id IS NOT NULL THEN c.id END) AS granted
      FROM companies c LEFT JOIN user_company_access a ON a.company_id=c.id AND a.user_id=?
      LEFT JOIN users u ON u.id=a.user_id AND u.status='active'
      LEFT JOIN user_company_roles ur ON ur.user_id=a.user_id AND ur.company_id=c.id
      LEFT JOIN role_permissions rp ON rp.role_id=ur.role_id
      LEFT JOIN permissions p ON p.id=rp.permission_id AND p.code=? WHERE c.is_active=1`).get(userId,permission) as
      {total:number;granted:number};
    if(!row.total||row.granted!==row.total) throw new ForbiddenException(`Company-scoped ${permission} permission required in every active company`);
  }
  companyUsers(actorId:string,companyId:string) {
    this.assertCompanyPermission(actorId,companyId,'companies:manage');
    return listCompanyUsers(this.db,companyId);
  }
  assertCompanyPermission(userId: string, companyId: string, permission: string) {
    const row=this.db.prepare(`SELECT 1 FROM companies c JOIN user_company_access a ON a.company_id=c.id
      JOIN users active_actor ON active_actor.id=a.user_id AND active_actor.status='active'
      JOIN user_company_roles ur ON ur.user_id=a.user_id AND ur.company_id=c.id JOIN role_permissions rp ON rp.role_id=ur.role_id
      JOIN permissions p ON p.id=rp.permission_id
      WHERE a.user_id=? AND c.id=? AND c.is_active=1 AND p.code=? LIMIT 1`).get(userId,companyId,permission);
    if (!row) throw new ForbiddenException(`Company access and ${permission} permission required`);
  }
  chart(userId: string, companyId: string, filters:{q?:string;parentAccountId?:string;includeInactive?:string}={}) {
    this.assertCompanyPermission(userId,companyId,'accounting:read');
    const clauses=['company_id=?'], values:[string|number]=[companyId];
    if (filters.q?.trim()) { const q=`%${filters.q.trim()}%`; clauses.push('(code LIKE ? OR name_ar LIKE ? OR name_en LIKE ?)'); values.push(q,q,q); }
    if (filters.parentAccountId) { clauses.push('parent_account_id=?'); values.push(filters.parentAccountId); }
    if (filters.includeInactive==='false' || filters.includeInactive==='0') clauses.push('is_active=1');
    return this.db.prepare(`SELECT id,code,name_ar,name_en,account_type,normal_balance,parent_account_id,
      system_key,is_posting,is_active,currency_mode,
      COALESCE((SELECT group_concat(currency, ',') FROM account_currency_support s WHERE s.account_id=accounts.id AND s.company_id=accounts.company_id AND s.is_active=1),'') AS supported_currencies
      FROM accounts WHERE ${clauses.join(' AND ')} ORDER BY code`).all(...values);
  }
  nextAccountCode(userId:string,companyId:string,parentAccountId:string) {
    this.assertCompanyPermission(userId,companyId,'accounting:read');
    return this.generatedChildCode(companyId,parentAccountId);
  }
  private generatedChildCode(companyId:string,parentAccountId:string) {
    const parent=this.db.prepare(`SELECT id,code,parent_account_id,is_posting,is_active FROM accounts WHERE id=? AND company_id=?`)
      .get(parentAccountId,companyId) as {id:string;code:string;parent_account_id:string|null;is_posting:number;is_active:number}|undefined;
    if (!parent||!parent.is_active) throw new NotFoundException('Parent account not found');
    if (parent.is_posting) throw new ConflictException('Posting accounts cannot have child accounts');
    if (!/^\d+$/.test(parent.code)) throw new ConflictException('Parent account has no numeric code range');
    const siblingRows=this.db.prepare('SELECT code FROM accounts WHERE company_id=? AND parent_account_id=?').all(companyId,parent.id) as {code:string}[];
    const numbers=siblingRows.map(row=>Number(row.code)).filter(Number.isSafeInteger);
    const parentNumber=Number(parent.code), step=parent.parent_account_id===null?100:1;
    let next=Math.max(parentNumber+step,...numbers.map(value=>value+step));
    while(this.db.prepare('SELECT 1 FROM accounts WHERE company_id=? AND code=?').get(companyId,String(next))) next+=step;
    if (!Number.isSafeInteger(next)) throw new ConflictException('No safe account code is available');
    return {companyId,parentAccountId:parent.id,parentCode:parent.code,code:String(next),step};
  }
  createAccount(userId:string,companyId:string,input:{nameAr:string;nameEn:string;accountType:'asset'|'liability'|'equity'|'revenue'|'expense';normalBalance:'debit'|'credit';parentAccountId:string;isPosting:boolean;currencyMode?:'single'|'multi'}) {
    this.assertCompanyPermission(userId,companyId,'accounting:write');
    return accountingTransaction(this.db, ()=>{
      const db=this.db;
      const parent=db.prepare(`SELECT id,code,parent_account_id,is_posting,is_active,account_type FROM accounts
        WHERE id=? AND company_id=?`).get(input.parentAccountId,companyId) as
        {id:string;code:string;parent_account_id:string|null;is_posting:number;is_active:number;account_type:string}|undefined;
      if(!parent||!parent.is_active) throw new NotFoundException('Parent account not found');
      if(parent.is_posting) throw new ConflictException('Posting accounts cannot have child accounts');
      if(input.accountType!==parent.account_type) throw new ConflictException('Child account type must match its parent account type');
      if(input.nameAr.trim().length<2||input.nameEn.trim().length<2) throw new BadRequestException('Account names are required');
      const {code}=this.generatedChildCode(companyId,parent.id);
      const id=`${companyId}:account-${randomUUID()}`;
      db.prepare(`INSERT INTO accounts(id,company_id,code,name_ar,name_en,account_type,normal_balance,parent_account_id,system_key,is_posting,currency_mode)
        VALUES(?,?,?,?,?,?,?,?,NULL,?,?)`).run(id,companyId,code,input.nameAr.trim(),input.nameEn.trim(),input.accountType,input.normalBalance,parent.id,input.isPosting?1:0,input.currencyMode??'single');
      db.prepare('UPDATE accounts SET is_posting=0 WHERE id=? AND company_id=?').run(parent.id,companyId);
      this.audit(userId,'account.created','account',id,{companyId,parentAccountId:parent.id,code,isPosting:input.isPosting});
      return {id,companyId,code,nameAr:input.nameAr.trim(),nameEn:input.nameEn.trim(),accountType:input.accountType,normalBalance:input.normalBalance,parentAccountId:parent.id,isPosting:input.isPosting,currencyMode:input.currencyMode??'single'};
    });
  }
  updateAccount(userId:string,companyId:string,accountId:string,input:{nameAr:string;nameEn:string;normalBalance:'debit'|'credit'}) {
    this.assertCompanyPermission(userId,companyId,'accounting:write');
    const account=this.db.prepare('SELECT id,system_key,is_active FROM accounts WHERE id=? AND company_id=?').get(accountId,companyId) as {id:string;system_key:string|null;is_active:number}|undefined;
    if(!account) throw new NotFoundException('Account not found');
    if(account.system_key) throw new ConflictException('System accounts cannot be edited');
    if(!Number(account.is_active)) throw new ConflictException('Inactive accounts cannot be edited');
    if(input.nameAr.trim().length<2||input.nameEn.trim().length<2) throw new BadRequestException('Account names are required');
    this.db.prepare('UPDATE accounts SET name_ar=?,name_en=?,normal_balance=? WHERE id=? AND company_id=?')
      .run(input.nameAr.trim(),input.nameEn.trim(),input.normalBalance,accountId,companyId);
    this.audit(userId,'account.updated','account',accountId,{companyId});
    return this.db.prepare('SELECT id,code,name_ar,name_en,account_type,normal_balance,parent_account_id,system_key,is_posting,is_active FROM accounts WHERE id=?').get(accountId);
  }
  setAccountStatus(userId:string,companyId:string,accountId:string,active:boolean) {
    this.assertCompanyPermission(userId,companyId,'accounting:write');
    const account=this.db.prepare('SELECT id,system_key,is_active,is_posting FROM accounts WHERE id=? AND company_id=?').get(accountId,companyId) as {id:string;system_key:string|null;is_active:number;is_posting:number}|undefined;
    if(!account) throw new NotFoundException('Account not found');
    if(account.system_key) throw new ConflictException('System accounts cannot be deactivated');
    if(!active) {
      const child=this.db.prepare('SELECT 1 FROM accounts WHERE parent_account_id=? AND company_id=? AND is_active=1 LIMIT 1').get(accountId,companyId);
      if(child) throw new ConflictException('Accounts with active children cannot be deactivated');
      const posted=this.db.prepare(`SELECT 1 FROM journal_lines jl JOIN journal_entries je ON je.id=jl.journal_entry_id WHERE jl.account_id=? AND je.company_id=? LIMIT 1`).get(accountId,companyId);
      if(posted) throw new ConflictException('Accounts used in journal entries cannot be deactivated');
    }
    this.db.prepare('UPDATE accounts SET is_active=? WHERE id=? AND company_id=?').run(active?1:0,accountId,companyId);
    this.audit(userId,active?'account.activated':'account.deactivated','account',accountId,{companyId});
    return {id:accountId,isActive:active};
  }
  configureCurrency(userId: string, companyId: string, currency: string) {
    this.assertCompanyPermission(userId,companyId,'companies:manage');
    this.costCenters.assertCompanyWide(userId,companyId);
    if (!/^[A-Z]{3}$/.test(currency)) throw new BadRequestException('Currency must be an uppercase ISO 4217 code');
    if(!this.db.prepare('SELECT 1 FROM currencies WHERE code=? AND is_active=1').get(currency))
      throw new BadRequestException('Currency is not active in the system currency catalog');
    const used=this.db.prepare(`SELECT 1 FROM journal_entries WHERE company_id=? AND status='posted'
      UNION ALL SELECT 1 FROM company_exchange_rates WHERE company_id=? LIMIT 1`).get(companyId,companyId);
    if (used) throw new ConflictException('Functional currency cannot change after posting or exchange-rate history begins');
    const result=this.db.prepare('UPDATE companies SET functional_currency=? WHERE id=? AND is_active=1').run(currency,companyId);
    if (!Number(result.changes)) throw new NotFoundException('Company not found');
    return { companyId,functionalCurrency:currency };
  }
  createJournal(userId: string, companyId: string, input: JournalInput) {
    this.assertCompanyPermission(userId,companyId,'accounting:write');
    return accountingTransaction(this.db, ()=>this.postEntryInTransaction(companyId,userId,input));
  }
  postEntryInTransaction(companyId: string, actorId: string|null, input: JournalInput, source?: {type:string;id:string}) {
    const company=this.db.prepare('SELECT functional_currency FROM companies WHERE id=?').get(companyId) as {functional_currency:string|null}|undefined;
    if (!company) throw new NotFoundException('Company not found');
    if (!company.functional_currency) throw new ConflictException('Configure the company functional currency before posting');
    if (input.currency!==company.functional_currency) throw new ConflictException('Journal currency must equal company functional currency');
    this.costCenters.assertLinesAllowed(actorId,companyId,input.lines);
    if (!input.description.trim() || input.description.length>500 || input.lines.length<2 || input.lines.length>200) {
      throw new BadRequestException('A journal requires a description and 2–200 lines');
    }
    let debits=0,credits=0;
    for (const line of input.lines) {
      const debit=line.debitMinor??0,credit=line.creditMinor??0;
      if (!Number.isSafeInteger(debit)||!Number.isSafeInteger(credit)||debit<0||credit<0||((debit>0)===(credit>0)))
        throw new BadRequestException('Each journal line must contain exactly one positive integer debit or credit');
      debits+=debit; credits+=credit;
      if (!Number.isSafeInteger(debits)||!Number.isSafeInteger(credits)) throw new BadRequestException('Journal amount exceeds safe integer range');
    }
    if (debits<=0||debits!==credits) throw new BadRequestException('Total debits must equal total credits and be greater than zero');
    const id=randomUUID(), occurredAt=new Date(input.occurredAt??Date.now()).toISOString(),day=occurredAt.slice(0,10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)||Number.isNaN(Date.parse(`${day}T00:00:00Z`))) throw new BadRequestException('Invalid journal date');
    const number=this.nextNumber(companyId,'journal',day.slice(0,7),'JE');
    this.db.prepare(`INSERT INTO journal_entries(id,company_id,entry_number,currency,occurred_at,description,source_type,source_id,created_by)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(id,companyId,number,input.currency,occurredAt,input.description.trim(),source?.type??null,source?.id??null,actorId);
    const add=this.db.prepare(`INSERT INTO journal_lines(id,journal_entry_id,company_id,account_id,description,debit_minor,credit_minor,cost_center_id)
      VALUES(?,?,?,?,?,?,?,?)`);
    for (const line of input.lines) add.run(randomUUID(),id,companyId,line.accountId,line.description?.slice(0,300)??'',line.debitMinor??0,line.creditMinor??0,line.costCenterId??null);
    this.db.prepare(`UPDATE journal_entries SET status='posted',posted_by=?,posted_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`)
      .run(actorId,id);
    this.audit(actorId,'accounting.entry_posted','journal_entry',id,{entryNumber:number,totalMinor:debits});
    if (this.notifications) this.notifications.enqueueForPermission({ companyId, type: source?.type === 'reversal' ? 'accounting_reversal_posted' : 'accounting_entry_posted', entityType: 'journal_entry', entityId: id,
      titleAr: source?.type === 'reversal' ? 'تم ترحيل عكس قيد' : 'تم ترحيل قيد محاسبي', titleEn: source?.type === 'reversal' ? 'Reversal posted' : 'Journal entry posted', bodyAr: `تم ترحيل القيد ${number} بإجمالي ${debits}`, bodyEn: `Journal entry ${number} was posted with total ${debits}`, actionPath: `/accounting/journals/${id}`, dedupeKey: `journal:${id}` }, 'accounting:read', `journal-posted:${id}`);
    return { id,entryNumber:number,currency:input.currency,totalMinor:debits,status:'posted' };
  }
  reverseJournal(userId: string, companyId: string, entryId: string, reason: string) {
    this.assertCompanyPermission(userId,companyId,'accounting:write');
    if (reason.trim().length<5||reason.length>500) throw new BadRequestException('A reversal reason is required');
    return accountingTransaction(this.db, ()=>this.reverseEntryInTransaction(userId,companyId,entryId,reason));
  }
  reverseEntryInTransaction(userId:string,companyId:string,entryId:string,reason:string) {
    const entry=this.db.prepare(`SELECT id,company_id,currency,description,status FROM journal_entries
      WHERE id=? AND company_id=?`).get(entryId,companyId) as {id:string;company_id:string;currency:string;description:string;status:string}|undefined;
    if (!entry||entry.status!=='posted') throw new NotFoundException('Posted journal entry not found');
    if (this.db.prepare('SELECT 1 FROM journal_reversals WHERE original_entry_id=?').get(entryId))
      throw new ConflictException('Journal entry has already been reversed');
    const lines=this.db.prepare(`SELECT account_id,description,debit_minor,credit_minor,cost_center_id FROM journal_lines
      WHERE journal_entry_id=? ORDER BY rowid`).all(entryId) as
      {account_id:string;description:string;debit_minor:number;credit_minor:number;cost_center_id:string|null}[];
    const reversal=this.postEntryInTransaction(companyId,userId,{currency:entry.currency,description:`عكس ${entry.description}: ${reason.trim()}`,
      lines:lines.map(l=>({accountId:l.account_id,description:`عكس: ${l.description}`,debitMinor:l.credit_minor,creditMinor:l.debit_minor,
        costCenterId:l.cost_center_id??undefined}))},
      {type:'reversal',id:entryId});
    this.db.prepare(`INSERT INTO journal_reversals(original_entry_id,reversal_entry_id,reversed_by,reason)
      VALUES(?,?,?,?)`).run(entryId,reversal.id,userId,reason.trim());
    return reversal;
  }
  journals(userId:string,companyId:string,from:string,to:string,limit=100,offset=0) {
    this.assertCompanyPermission(userId,companyId,'accounting:read');
    const range=accountingDateRange(from,to); const page=accountingPage(limit,offset);
    return this.db.prepare(`SELECT e.id,e.entry_number,e.currency,e.occurred_at,e.description,e.status,e.posted_at,
      COALESCE(sum(l.debit_minor),0) AS total_debit_minor,COALESCE(sum(l.credit_minor),0) AS total_credit_minor
      FROM journal_entries e LEFT JOIN journal_lines l ON l.journal_entry_id=e.id
      WHERE e.company_id=? AND e.status='posted' AND date(e.occurred_at) BETWEEN ? AND ?
      GROUP BY e.id ORDER BY e.occurred_at DESC,e.entry_number DESC LIMIT ? OFFSET ?`)
      .all(companyId,range.from,range.to,page.limit,page.offset);
  }
  trialBalance(userId:string,companyId:string,from:string,to:string) {
    this.assertCompanyPermission(userId,companyId,'reports:read'); const range=accountingDateRange(from,to);
    return this.db.prepare(`SELECT a.id,a.code,a.name_ar,a.account_type,
      COALESCE(sum(CASE WHEN e.id IS NOT NULL THEN l.debit_minor ELSE 0 END),0) AS debit_minor,
      COALESCE(sum(CASE WHEN e.id IS NOT NULL THEN l.credit_minor ELSE 0 END),0) AS credit_minor
      FROM accounts a LEFT JOIN journal_lines l ON l.account_id=a.id AND l.company_id=a.company_id
      LEFT JOIN journal_entries e ON e.id=l.journal_entry_id AND e.status='posted' AND date(e.occurred_at) BETWEEN ? AND ?
      WHERE a.company_id=? AND a.is_posting=1 GROUP BY a.id ORDER BY a.code`)
      .all(range.from,range.to,companyId);
  }
  profitAndLoss(userId:string,companyId:string,from:string,to:string) {
    this.assertCompanyPermission(userId,companyId,'reports:read'); const range=accountingDateRange(from,to);
    return this.db.prepare(`SELECT a.code,a.name_ar,a.account_type,
      sum(CASE WHEN a.account_type='revenue' THEN l.credit_minor-l.debit_minor ELSE l.debit_minor-l.credit_minor END) AS amount_minor
      FROM accounts a JOIN journal_lines l ON l.account_id=a.id AND l.company_id=a.company_id
      JOIN journal_entries e ON e.id=l.journal_entry_id AND e.status='posted'
      WHERE a.company_id=? AND a.is_posting=1 AND a.account_type IN ('revenue','expense') AND date(e.occurred_at) BETWEEN ? AND ?
      GROUP BY a.id ORDER BY a.code`).all(companyId,range.from,range.to);
  }
  balanceSheet(userId:string,companyId:string,asOf:string) {
    this.assertCompanyPermission(userId,companyId,'reports:read');
    accountingDateRange(asOf, asOf);
    const accounts=this.db.prepare(`SELECT a.id,a.code,a.name_ar,a.account_type,
      COALESCE(sum(CASE WHEN e.id IS NULL THEN 0 WHEN a.account_type='asset' THEN l.debit_minor-l.credit_minor
        ELSE l.credit_minor-l.debit_minor END),0) AS balance_minor
      FROM accounts a LEFT JOIN journal_lines l ON l.account_id=a.id AND l.company_id=a.company_id
      LEFT JOIN journal_entries e ON e.id=l.journal_entry_id AND e.status='posted' AND date(e.occurred_at)<=?
      WHERE a.company_id=? AND a.is_posting=1 AND a.account_type IN ('asset','liability','equity')
      GROUP BY a.id ORDER BY a.code`).all(asOf,companyId) as {id:string;code:string;name_ar:string;account_type:string;balance_minor:number}[];
    // Both revenue and expense contribute credit-minus-debit to net income:
    // expense debit balances reduce equity; never add expenses as profit.
    const profit=this.db.prepare(`SELECT COALESCE(sum(l.credit_minor-l.debit_minor),0) AS net FROM accounts a JOIN journal_lines l ON l.account_id=a.id AND l.company_id=a.company_id
      JOIN journal_entries e ON e.id=l.journal_entry_id AND e.company_id=a.company_id AND e.status='posted' WHERE a.company_id=? AND date(e.occurred_at)<=?
      AND a.account_type IN ('revenue','expense')`).get(companyId,asOf) as {net:number};
    const assets=accounts.filter(a=>a.account_type==='asset');
    const obligations=accounts.filter(a=>a.account_type==='liability');
    const equity=accounts.filter(a=>a.account_type==='equity');
    const assetsMinor=assets.reduce((n,a)=>n+a.balance_minor,0);
    const liabilitiesMinor=obligations.reduce((n,a)=>n+a.balance_minor,0);
    const equityMinor=equity.reduce((n,a)=>n+a.balance_minor,0)+profit.net;
    return {asOf,assets,liabilities:obligations,equity,netIncomeMinor:profit.net,
      totals:{assetsMinor,liabilitiesMinor,equityMinor,liabilitiesAndEquityMinor:liabilitiesMinor+equityMinor,
        balanced:assetsMinor===liabilitiesMinor+equityMinor}};
  }
  closePeriod(userId:string,companyId:string,startsOn:string,endsOn:string) {
    this.assertCompanyPermission(userId,companyId,'accounting:write');
    this.costCenters.assertCompanyWide(userId,companyId);
    const range=accountingDateRange(startsOn,endsOn);
    if(range.from===range.to) throw new BadRequestException('Period must cover at least two dates');
    // The end date is inclusive: close only after its UTC day has ended.
    // Never accept a future lock as evidence of annual close/open execution.
    if(range.to>=new Date().toISOString().slice(0,10)) throw new ConflictException('Accounting period has not ended');
    const policy=this.db.prepare('SELECT fiscal_starts_on FROM company_accounting_policies WHERE company_id=?').get(companyId) as {fiscal_starts_on:string}|undefined;
    if(policy){
      const [,month,day]=policy.fiscal_starts_on.split('-').map(Number);
      const boundary=(year:number)=>new Date(Date.UTC(year,month-1,Math.min(day,new Date(Date.UTC(year,month,0)).getUTCDate()))).toISOString().slice(0,10);
      const y=Number(range.from.slice(0,4)),next=boundary(y)>range.from?boundary(y):boundary(y+1);
      if(range.to>=next)throw new ConflictException('Close each fiscal year separately; the period crosses the configured year boundary');
    }
    return accountingTransaction(this.db, ()=>{
      const overlap=this.db.prepare(`SELECT id,starts_on,ends_on,status FROM fiscal_periods WHERE company_id=?
        AND starts_on<=? AND ends_on>=?`).all(companyId,range.to,range.from) as {id:string;starts_on:string;ends_on:string;status:string}[];
      if(overlap.some(p=>p.starts_on!==range.from||p.ends_on!==range.to)) throw new ConflictException('Accounting periods may not overlap');
      if(overlap.some(p=>p.status==='closed')) throw new ConflictException('Accounting period is already closed');
      const drafts=this.db.prepare(`SELECT count(*) AS n FROM journal_entries WHERE company_id=? AND status='draft'
        AND date(occurred_at) BETWEEN ? AND ?`).get(companyId,range.from,range.to) as {n:number};
      if(drafts.n) throw new ConflictException('Resolve draft entries before closing the period');
      const id=overlap[0]?.id??randomUUID();
      this.db.prepare(`INSERT INTO fiscal_periods(id,company_id,starts_on,ends_on,status,closed_by,closed_at)
        VALUES(?,?,?,?,'closed',?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        ON CONFLICT(company_id,starts_on,ends_on) DO UPDATE SET status='closed',closed_by=excluded.closed_by,closed_at=excluded.closed_at`)
        .run(id,companyId,range.from,range.to,userId);
      this.audit(userId,'accounting.period_closed','fiscal_period',id,{startsOn:range.from,endsOn:range.to});
      return {id,companyId,startsOn:range.from,endsOn:range.to,status:'closed'};
    });
  }
  applyCredit(userId:string,companyId:string,input:{requestedLimitMinor:number;businessName:string;registrationRef?:string}) {
    const member=this.db.prepare(`SELECT 1 FROM user_company_access a JOIN companies c ON c.id=a.company_id
      WHERE a.user_id=? AND a.company_id=? AND c.is_active=1`).get(userId,companyId);
    if(!member) {
      this.audit(userId,'customer.credit_application_denied','user',userId,{companyId,result:'membership_required'});
      throw new NotFoundException('Customer account not found');
    }
    try { this.assertCompanyPermission(userId,companyId,'customers:credit:apply'); }
    catch(error) {
      this.audit(userId,'customer.credit_application_denied','user',userId,{companyId,result:'permission_required'});
      throw error;
    }
    if (!Number.isSafeInteger(input.requestedLimitMinor)||input.requestedLimitMinor<=0) throw new BadRequestException('Requested limit must be a positive integer');
    if (input.businessName.trim().length<2||input.businessName.length>160) throw new BadRequestException('Business name is required');
    return accountingTransaction(this.db, ()=>{
      const customer=this.db.prepare('SELECT id,customer_type FROM customers WHERE company_id=? AND user_id=?').get(companyId,userId) as
        {id:string;customer_type:string}|undefined;
      if (!customer) throw new NotFoundException('Customer account not found');
      if (customer.customer_type==='guest') throw new BadRequestException('Guest account cannot apply for credit');
      const id=randomUUID();
      this.db.prepare(`INSERT INTO credit_applications(id,customer_id,requested_limit_minor,business_name,registration_ref)
        VALUES(?,?,?,?,?)`).run(id,customer.id,input.requestedLimitMinor,input.businessName.trim(),input.registrationRef?.trim()||null);
      this.db.prepare(`INSERT INTO customer_credit_profiles(customer_id,status,requested_limit_minor)
        VALUES(?,'pending',?) ON CONFLICT(customer_id) DO UPDATE SET status='pending',requested_limit_minor=excluded.requested_limit_minor,
        approved_limit_minor=NULL,terms_days=NULL,reviewed_by=NULL,reviewed_at=NULL,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
        .run(customer.id,input.requestedLimitMinor);
      this.db.prepare("UPDATE customers SET credit_status='pending' WHERE id=?").run(customer.id);
      this.audit(userId,'customer.credit_applied','customer',customer.id,{applicationId:id});
      return {id,status:'pending'};
    });
  }
  reviewCredit(userId:string,companyId:string,applicationId:string,decision:'approved'|'rejected',limitMinor?:number,termsDays?:number) {
    try { this.assertCompanyPermission(userId,companyId,'customers:credit:approve'); }
    catch {
      this.audit(userId,'customer.credit_decision_denied','credit_application',applicationId,{companyId,result:'scope_not_authorized'});
      throw new NotFoundException('Pending credit application not found');
    }
    if (decision==='approved'&&(!Number.isSafeInteger(limitMinor)||!limitMinor||limitMinor<=0||!Number.isInteger(termsDays)||!termsDays||termsDays<1||termsDays>365))
      throw new BadRequestException('Approval requires a positive limit and payment terms between 1 and 365 days');
    return accountingTransaction(this.db, ()=>{
      const row=this.db.prepare(`SELECT a.id,a.customer_id,a.requested_limit_minor,a.status FROM credit_applications a
        JOIN customers c ON c.id=a.customer_id WHERE a.id=? AND c.company_id=?`).get(applicationId,companyId) as
        {id:string;customer_id:string;requested_limit_minor:number;status:string}|undefined;
      if (!row||row.status!=='pending') throw new NotFoundException('Pending credit application not found');
      if (decision==='approved'&&limitMinor!>row.requested_limit_minor) throw new BadRequestException('Approved limit cannot exceed the requested limit');
      this.db.prepare(`UPDATE credit_applications SET status=?,reviewed_by=?,reviewed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`)
        .run(decision,userId,applicationId);
      const approvedLimit=decision==='approved'?limitMinor!:null;
      const approvedTerms=decision==='approved'?termsDays!:null;
      this.db.prepare(`UPDATE customer_credit_profiles SET status=?,approved_limit_minor=?,terms_days=?,reviewed_by=?,
        reviewed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE customer_id=?`)
        .run(decision,approvedLimit,approvedTerms,userId,row.customer_id);
      this.db.prepare('UPDATE customers SET customer_type=?,credit_status=? WHERE id=?')
        .run(decision==='approved'?'credit':'cash',decision,row.customer_id);
      this.audit(userId,'customer.credit_reviewed','customer',row.customer_id,{applicationId,decision,limitMinor:limitMinor??null,termsDays:termsDays??null});
      return {applicationId,status:decision,limitMinor:limitMinor??null,termsDays:termsDays??null};
    });
  }
  creditCapacity(companyId:string,customerId:string,amountMinor:number) {
    const customer=this.db.prepare(`SELECT c.customer_type,c.credit_status,c.receivable_account_id,p.approved_limit_minor
      FROM customers c LEFT JOIN customer_credit_profiles p ON p.customer_id=c.id
      WHERE c.id=? AND c.company_id=?`).get(customerId,companyId) as
      {customer_type:string;credit_status:string;receivable_account_id:string;approved_limit_minor:number|null}|undefined;
    if (!customer) throw new NotFoundException('Customer account not found');
    if (customer.customer_type==='credit') {
      if (customer.credit_status!=='approved'||!customer.approved_limit_minor) throw new ForbiddenException('Credit is not approved');
      const balance=this.accountBalance(companyId,customer.receivable_account_id);
      if (balance+amountMinor>customer.approved_limit_minor) throw new ConflictException('Credit limit would be exceeded');
    }
    return customer;
  }
  accountBalance(companyId:string,accountId:string) {
    const result=this.db.prepare(`SELECT COALESCE(sum(l.debit_minor-l.credit_minor),0) AS balance FROM journal_lines l
      JOIN journal_entries e ON e.id=l.journal_entry_id WHERE l.company_id=? AND l.account_id=? AND e.status='posted'`)
      .get(companyId,accountId) as {balance:number}; return result.balance;
  }
  recordReceipt(userId:string,companyId:string,input:{invoiceId:string;amountMinor:number;currency?:string;method:string;bankAccountId?:string;walletAccountId?:string;idempotencyKey:string}) {
    this.assertCompanyPermission(userId,companyId,'payments:write');
    if (!Number.isSafeInteger(input.amountMinor)||input.amountMinor<=0||input.idempotencyKey.length<16||input.idempotencyKey.length>128)
      throw new BadRequestException('Positive amount and a 16–128 character idempotency key are required');
    if ((input.method==='cash'&&(input.bankAccountId||input.walletAccountId))||(input.method!=='cash'&&((!input.bankAccountId&&!input.walletAccountId)||(!!input.bankAccountId&&!!input.walletAccountId))))
      throw new BadRequestException('Cash receipts cannot select a destination; non-cash receipts require exactly one active bank or wallet');
    return accountingTransaction(this.db, ()=>{
      const old=this.db.prepare(`SELECT id,invoice_id,amount_minor,method,currency,tender_currency,tender_amount_minor,bank_account_id,wallet_account_id FROM payment_receipts
        WHERE company_id=? AND idempotency_key=?`).get(companyId,input.idempotencyKey) as
        {id:string;invoice_id:string;amount_minor:number;method:string;currency:string;tender_currency:string|null;tender_amount_minor:number|null;bank_account_id:string|null;wallet_account_id:string|null}|undefined;
      if (old) {
        const currency=input.currency??old.currency;
        const amount=old.tender_amount_minor??old.amount_minor;
        if (old.invoice_id!==input.invoiceId||amount!==input.amountMinor||currency!==(old.tender_currency??old.currency)
          ||old.method!==input.method||old.bank_account_id!==(input.bankAccountId??null)||old.wallet_account_id!==(input.walletAccountId??null))
          throw new ConflictException('Idempotency key reused with different payment details');
        return this.db.prepare('SELECT * FROM payment_receipts WHERE id=?').get(old.id);
      }
      const invoice=this.db.prepare(`SELECT id,order_id,customer_id,warehouse_id,currency,total_minor,paid_minor,status FROM sales_invoices
        WHERE id=? AND company_id=?`).get(input.invoiceId,companyId) as
        {id:string;order_id:string;customer_id:string;warehouse_id:string;currency:string;total_minor:number;paid_minor:number;status:string}|undefined;
      if (!invoice||!['issued','partially_paid'].includes(invoice.status)) throw new NotFoundException('Open invoice not found');
      this.assertWarehouseCostCenterAccess(userId,companyId,invoice.warehouse_id);
      const tenderCurrency=input.currency??invoice.currency;
      const quote=this.currency.convert(companyId,tenderCurrency,invoice.currency,input.amountMinor);
      const baseAmount=quote.toAmountMinor;
      if(baseAmount<=0) throw new BadRequestException('Converted receipt is below one minor unit of the functional currency');
      const outstanding=(this.db.prepare('SELECT outstanding_minor FROM invoice_aftercare_balances WHERE invoice_id=?').get(invoice.id) as {outstanding_minor:number}).outstanding_minor;
      if (baseAmount>outstanding) throw new ConflictException('Receipt exceeds invoice balance after currency conversion');
      const customer=this.db.prepare('SELECT receivable_account_id FROM customers WHERE id=?').get(invoice.customer_id) as {receivable_account_id:string};
      const destination=input.bankAccountId?this.db.prepare(`SELECT b.ledger_account_id FROM bank_accounts b
        JOIN accounts a ON a.id=b.ledger_account_id AND a.company_id=b.company_id
        WHERE b.id=? AND b.company_id=? AND b.is_active=1 AND a.account_type='asset' AND a.is_posting=1 AND a.is_active=1`)
        .get(input.bankAccountId,companyId) as {ledger_account_id:string}|undefined:input.walletAccountId?this.db.prepare(`SELECT w.ledger_account_id FROM wallet_accounts w
        JOIN accounts a ON a.id=w.ledger_account_id AND a.company_id=w.company_id
        WHERE w.id=? AND w.company_id=? AND w.is_active=1 AND a.account_type='asset' AND a.is_posting=1 AND a.is_active=1`)
        .get(input.walletAccountId,companyId) as {ledger_account_id:string}|undefined:undefined;
      if(input.method!=='cash'&&!destination) throw new BadRequestException('Select an active bank or wallet account belonging to this company');
      const depositAccount=destination?.ledger_account_id??this.accountId(companyId,'cash');
      const costCenterId=(this.db.prepare('SELECT cost_center_id FROM warehouses WHERE id=? AND company_id=?')
        .get(invoice.warehouse_id,companyId) as {cost_center_id:string|null}).cost_center_id??undefined;
      const policy=receiptPolicy(this.db,invoice.order_id);
      const credit=policy&&!policy.recognized_at?receiptAccount(this.db,companyId,'customer_advances'):customer.receivable_account_id;
      const journal=this.postEntryInTransaction(companyId,userId,{currency:invoice.currency,description:`تحصيل فاتورة ${input.invoiceId}`,
        lines:[{accountId:depositAccount,debitMinor:baseAmount,costCenterId},{accountId:credit,creditMinor:baseAmount,costCenterId}]},
        {type:'payment_receipt',id:input.idempotencyKey});
      const receiptId=randomUUID(),number=this.nextNumber(companyId,'receipt',new Date().toISOString().slice(0,7),'RC');
      this.db.prepare(`INSERT INTO payment_receipts(id,company_id,invoice_id,customer_id,receipt_number,method,currency,amount_minor,journal_entry_id,
        idempotency_key,received_by,tender_currency,tender_amount_minor,conversion_rate_numerator,conversion_rate_denominator,fx_effective_at,bank_account_id,wallet_account_id)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(receiptId,companyId,invoice.id,invoice.customer_id,number,input.method,invoice.currency,
        baseAmount,journal.id,input.idempotencyKey,userId,tenderCurrency,input.amountMinor,quote.rateNumerator,quote.rateDenominator,quote.effectiveAt,input.bankAccountId??null,input.walletAccountId??null);
      const paid=invoice.paid_minor+baseAmount;
      this.db.prepare('UPDATE sales_invoices SET paid_minor=?,status=? WHERE id=?')
        .run(paid,paid===invoice.total_minor?'paid':'partially_paid',invoice.id);
      this.audit(userId,'payment.received','payment_receipt',receiptId,{invoiceId:invoice.id,amountMinor:baseAmount,currency:invoice.currency,
        tenderAmountMinor:input.amountMinor,tenderCurrency,bankAccountId:input.bankAccountId??null,walletAccountId:input.walletAccountId??null,
        conversionRate:[quote.rateNumerator,quote.rateDenominator],effectiveAt:quote.effectiveAt});
      if (this.notifications) this.notifications.enqueueForPermission({ companyId, type: 'payment_received', entityType: 'payment_receipt', entityId: receiptId,
        titleAr: 'تم تسجيل تحصيل', titleEn: 'Payment received', bodyAr: `تم تسجيل تحصيل للفاتورة ${invoice.id}`, bodyEn: `A payment receipt was posted for invoice ${invoice.id}`, actionPath: `/accounting/receipts/${receiptId}`, dedupeKey: `receipt:${receiptId}` }, 'accounting:read', `receipt-posted:${receiptId}`);
      return this.db.prepare('SELECT * FROM payment_receipts WHERE id=?').get(receiptId);
    });
  }
  assertWarehouseCostCenterAccess(userId:string,companyId:string,warehouseId:string){
    this.costCenters.assertWarehouseAllowed(userId,companyId,warehouseId);
  }
  warehouseIdsInScope(userId:string,companyId:string){
    return this.costCenters.warehouseIdsInScope(userId,companyId);
  }
  accountId(companyId:string,systemKey:string) {
    const row=this.db.prepare('SELECT id FROM accounts WHERE company_id=? AND system_key=? AND is_posting=1 AND is_active=1')
      .get(companyId,systemKey) as {id:string}|undefined;
    if (!row) throw new ConflictException(`Required account ${systemKey} is not configured`); return row.id;
  }
  nextNumber(companyId:string,type:'journal'|'invoice'|'receipt'|'stock',period:string,prefix:string) {
    const row=this.db.prepare(`INSERT INTO document_sequences(company_id,document_type,period_key,last_value) VALUES(?,?,?,1)
      ON CONFLICT(company_id,document_type,period_key) DO UPDATE SET last_value=last_value+1 RETURNING last_value`)
      .get(companyId,type,period) as {last_value:number};
    const code=(this.db.prepare('SELECT code FROM companies WHERE id=?').get(companyId) as {code:string}).code;
    return `${prefix}-${code}-${period.replace('-','')}-${String(row.last_value).padStart(6,'0')}`;
  }
  audit(actor:string|null,action:string,type:string,id:string,metadata:Record<string,unknown>) {
    this.db.prepare(`INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json)
      VALUES(?,?,?,?,?,?)`).run(randomUUID(),actor,action,type,id,JSON.stringify(metadata));
  }

}
