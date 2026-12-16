import { BadRequestException, Injectable } from '@nestjs/common';
import { AccountingService } from './accounting.service';
import { CostCenterService } from './cost-centers.service';
import { CurrencyService } from './currency.service';
import { DatabaseService } from '../database.service';

type Movement={company_id:string;occurred_at:string;code:string;name_ar:string;name_en:string;account_type:'asset'|'liability'|'equity'|'revenue'|'expense';debit_minor:number;credit_minor:number};
type Company={id:string;code:string;name_ar:string;name_en:string;functional_currency:string};
type CenterFilter={sql:string;values:string[];empty:boolean};
@Injectable()
export class FinancialReportingService {
  constructor(private readonly store:DatabaseService,private readonly accounting:AccountingService,
    private readonly currency:CurrencyService,private readonly centers:CostCenterService){}
  private get db(){return this.store.database;}

  trialBalance(userId:string,companies:string[],from:string,to:string,reportCurrency:string,costCenterId?:string,customerId?:string){
    const contexts=this.contexts(userId,companies,from,to,reportCurrency,costCenterId,customerId),accounts=new Map<string,Record<string,unknown>>(),companyTotals=[] as Record<string,unknown>[],rates=new Map<string,object>();
    for(const {company,scope} of contexts){
      let companyDebit=0,companyCredit=0;
      for(const row of this.movements(company.id,from,to,scope,customerId)){
        const debit=this.convert(company,row.debit_minor,reportCurrency,row.occurred_at,rates);
        const credit=this.convert(company,row.credit_minor,reportCurrency,row.occurred_at,rates);
        const key=`${row.code}|${row.account_type}`;const item=accounts.get(key)??{code:row.code,nameAr:row.name_ar,nameEn:row.name_en,accountType:row.account_type,debitMinor:0,creditMinor:0};
        item.debitMinor=this.add(item.debitMinor as number,debit);item.creditMinor=this.add(item.creditMinor as number,credit);
        accounts.set(key,item);companyDebit=this.add(companyDebit,debit);companyCredit=this.add(companyCredit,credit);
      }
      companyTotals.push({companyId:company.id,companyCode:company.code,functionalCurrency:company.functional_currency,
        debitMinor:companyDebit,creditMinor:companyCredit});
    }
    const rows=[...accounts.values()].sort((a,b)=>String(a.code).localeCompare(String(b.code)));
    const debitMinor=rows.reduce((n,row)=>this.add(n,row.debitMinor as number),0);
    const creditMinor=rows.reduce((n,row)=>this.add(n,row.creditMinor as number),0);
    return {from,to,reportCurrency,translationBasis:'transaction_timestamp',rows,totals:{debitMinor,creditMinor,balanced:debitMinor===creditMinor},companies:companyTotals,exchangeRates:[...rates.values()]};
  }

  profitAndLoss(userId:string,companies:string[],from:string,to:string,reportCurrency:string,costCenterId?:string,customerId?:string){
    const contexts=this.contexts(userId,companies,from,to,reportCurrency,costCenterId,customerId),accounts=new Map<string,Record<string,unknown>>(),rates=new Map<string,object>();
    const companyTotals=[] as Record<string,unknown>[];
    for(const {company,scope} of contexts){
      let revenueMinor=0,expenseMinor=0;
      for(const row of this.movements(company.id,from,to,scope,customerId)){
        if(row.account_type!=='revenue'&&row.account_type!=='expense')continue;
        const debit=this.convert(company,row.debit_minor,reportCurrency,row.occurred_at,rates);
        const credit=this.convert(company,row.credit_minor,reportCurrency,row.occurred_at,rates);
        const amount=row.account_type==='revenue'?this.add(credit,-debit):this.add(debit,-credit);
        const key=`${row.code}|${row.account_type}`;const item=accounts.get(key)??{code:row.code,nameAr:row.name_ar,nameEn:row.name_en,accountType:row.account_type,amountMinor:0};
        item.amountMinor=this.add(item.amountMinor as number,amount);accounts.set(key,item);
        if(row.account_type==='revenue')revenueMinor=this.add(revenueMinor,amount);else expenseMinor=this.add(expenseMinor,amount);
      }
      companyTotals.push({companyId:company.id,companyCode:company.code,functionalCurrency:company.functional_currency,
        revenueMinor,expenseMinor,netIncomeMinor:this.add(revenueMinor,-expenseMinor)});
    }
    const rows=[...accounts.values()].sort((a,b)=>String(a.code).localeCompare(String(b.code)));
    const revenueMinor=companyTotals.reduce((n,c)=>this.add(n,c.revenueMinor as number),0);
    const expenseMinor=companyTotals.reduce((n,c)=>this.add(n,c.expenseMinor as number),0);
    return {from,to,reportCurrency,translationBasis:'transaction_timestamp',rows,
      totals:{revenueMinor,expenseMinor,netIncomeMinor:this.add(revenueMinor,-expenseMinor)},companies:companyTotals,exchangeRates:[...rates.values()]};
  }

  balanceSheet(userId:string,companies:string[],asOf:string,reportCurrency:string,costCenterId?:string,customerId?:string){
    this.validateDate(asOf);const contexts=this.contexts(userId,companies,'0001-01-01',asOf,reportCurrency,costCenterId,customerId);
    const accounts=new Map<string,Record<string,unknown>>(),rates=new Map<string,object>(),companyTotals=[] as Record<string,unknown>[];
    for(const {company,scope} of contexts){
      let assets=0,liabilities=0,equity=0;
      const filter=this.centerFilter(scope,'l');if(filter.empty){companyTotals.push({companyId:company.id,assetsMinor:0,liabilitiesMinor:0,equityMinor:0,netIncomeMinor:0,translationAdjustmentMinor:0});continue;}
      const customerFilter=this.customerFilter(customerId,'e');
      const rows=this.db.prepare(`SELECT a.code,a.name_ar,a.name_en,a.account_type,
        COALESCE(sum(CASE WHEN e.id IS NOT NULL THEN l.debit_minor ELSE 0 END),0) debit_minor,
        COALESCE(sum(CASE WHEN e.id IS NOT NULL THEN l.credit_minor ELSE 0 END),0) credit_minor FROM accounts a
        LEFT JOIN journal_lines l ON l.account_id=a.id AND l.company_id=a.company_id${filter.sql}
        LEFT JOIN journal_entries e ON e.id=l.journal_entry_id AND e.status='posted' AND date(e.occurred_at)<=?
        WHERE a.company_id=? AND a.is_posting=1 AND a.account_type IN ('asset','liability','equity')${customerFilter.sql}
        GROUP BY a.id ORDER BY a.code`).all(...filter.values,`${asOf}T23:59:59.999Z`,company.id,...customerFilter.values) as
        {code:string;name_ar:string;name_en:string;account_type:'asset'|'liability'|'equity';debit_minor:number;credit_minor:number}[];
      for(const row of rows){
        const debit=this.convert(company,row.debit_minor,reportCurrency,`${asOf}T23:59:59.999Z`,rates);
        const credit=this.convert(company,row.credit_minor,reportCurrency,`${asOf}T23:59:59.999Z`,rates);
        const balance=row.account_type==='asset'?this.add(debit,-credit):this.add(credit,-debit);
        const key=`${row.code}|${row.account_type}`,item=accounts.get(key)??{code:row.code,nameAr:row.name_ar,nameEn:row.name_en,accountType:row.account_type,balanceMinor:0};
        item.balanceMinor=this.add(item.balanceMinor as number,balance);accounts.set(key,item);
        if(row.account_type==='asset')assets=this.add(assets,balance);else if(row.account_type==='liability')liabilities=this.add(liabilities,balance);else equity=this.add(equity,balance);
      }
      const netIncome=this.netIncomeThrough(company,asOf,reportCurrency,scope,rates,customerId);
      const translationAdjustment=this.add(this.add(assets,-liabilities),this.add(this.add(-equity,-netIncome),0));
      companyTotals.push({companyId:company.id,companyCode:company.code,functionalCurrency:company.functional_currency,assetsMinor:assets,
        liabilitiesMinor:liabilities,equityMinor:equity,netIncomeMinor:netIncome,translationAdjustmentMinor:translationAdjustment});
    }
    const rows=[...accounts.values()].sort((a,b)=>String(a.code).localeCompare(String(b.code)));
    const assetsMinor=companyTotals.reduce((n,c)=>this.add(n,c.assetsMinor as number),0);
    const liabilitiesMinor=companyTotals.reduce((n,c)=>this.add(n,c.liabilitiesMinor as number),0);
    const baseEquity=companyTotals.reduce((n,c)=>this.add(n,c.equityMinor as number),0);
    const netIncomeMinor=companyTotals.reduce((n,c)=>this.add(n,c.netIncomeMinor as number),0);
    const translationAdjustmentMinor=companyTotals.reduce((n,c)=>this.add(n,c.translationAdjustmentMinor as number),0);
    const equityMinor=baseEquity+netIncomeMinor+translationAdjustmentMinor;
    return {asOf,reportCurrency,translationBasis:{balanceSheet:'period_end_rate',incomeStatement:'transaction_timestamp'},rows,
      totals:{assetsMinor,liabilitiesMinor,equityMinor,netIncomeMinor,translationAdjustmentMinor,
        liabilitiesAndEquityMinor:liabilitiesMinor+equityMinor,balanced:assetsMinor===liabilitiesMinor+equityMinor},
      companies:companyTotals,exchangeRates:[...rates.values()]};
  }

  private netIncomeThrough(company:Company,asOf:string,target:string,scope:string[]|null,rates:Map<string,object>,customerId?:string){
    let net=0;for(const row of this.movements(company.id,'0001-01-01',asOf,scope,customerId)){
      if(row.account_type!=='revenue'&&row.account_type!=='expense')continue;
      const debit=this.convert(company,row.debit_minor,target,row.occurred_at,rates),credit=this.convert(company,row.credit_minor,target,row.occurred_at,rates);
      net=this.add(net,row.account_type==='revenue'?this.add(credit,-debit):this.add(debit,-credit));
    }return net;
  }

  private movements(companyId:string,from:string,to:string,scope:string[]|null,customerId?:string){
    const filter=this.centerFilter(scope,'l');if(filter.empty)return [] as Movement[];
    const customerFilter=this.customerFilter(customerId,'e');
    return this.db.prepare(`SELECT e.company_id,e.occurred_at,a.code,a.name_ar,a.name_en,a.account_type,
      sum(l.debit_minor) debit_minor,sum(l.credit_minor) credit_minor FROM journal_lines l
      JOIN journal_entries e ON e.id=l.journal_entry_id JOIN accounts a ON a.id=l.account_id AND a.company_id=l.company_id
      WHERE e.company_id=? AND e.status='posted' AND date(e.occurred_at) BETWEEN ? AND ?${filter.sql}${customerFilter.sql}
      GROUP BY e.id,a.id ORDER BY e.occurred_at,a.code`).all(companyId,from,to,...filter.values,...customerFilter.values) as Movement[];
  }

  private contexts(userId:string,companyIds:string[],from:string,to:string,target:string,costCenterId?:string,customerId?:string){
    this.validateRange(from,to);this.assertCurrency(target);
    const unique=[...new Set(companyIds)];if(!unique.length||unique.length>20||unique.length!==companyIds.length)
      throw new BadRequestException('Provide 1–20 unique company ids');
    if(costCenterId&&unique.length>1)throw new BadRequestException('A costCenterId filter is only valid for a single-company report');
    if(customerId&&unique.length>1)throw new BadRequestException('A customerId filter is only valid for a single-company report');
    return unique.map(companyId=>{
      this.accounting.assertCompanyPermission(userId,companyId,'reports:read');
      const company=this.db.prepare('SELECT id,code,name_ar,name_en,functional_currency FROM companies WHERE id=? AND is_active=1')
        .get(companyId) as Company|undefined;
      if(!company?.functional_currency)throw new BadRequestException(`Company ${companyId} has no functional currency`);
      if(customerId&&!this.db.prepare('SELECT 1 FROM customers WHERE id=? AND company_id=? AND is_active=1').get(customerId,companyId)) throw new BadRequestException('Customer does not belong to the selected company');
      const scope=this.centers.scopeFor(userId,companyId,costCenterId);
      return {company,scope};
    });
  }
  private centerFilter(scope:string[]|null,alias:string):CenterFilter{
    if(scope===null)return {sql:'',values:[],empty:false};
    if(!scope.length)return {sql:'',values:[],empty:true};
    return {sql:` AND ${alias}.cost_center_id IN (${scope.map(()=>'?').join(',')})`,values:scope,empty:false};
  }
  private customerFilter(customerId:string|undefined,alias:string):CenterFilter{
    if(!customerId)return {sql:'',values:[],empty:false};
    return {sql:` AND ((${alias}.source_type='sales_invoice' AND EXISTS (SELECT 1 FROM sales_invoices si WHERE si.id=${alias}.source_id AND si.customer_id=?)) OR (${alias}.source_type='sales_return' AND EXISTS (SELECT 1 FROM sales_returns sr JOIN sales_invoices si ON si.id=sr.invoice_id WHERE sr.id=${alias}.source_id AND si.customer_id=?)) OR (${alias}.source_type='customer_refund' AND EXISTS(SELECT 1 FROM customer_refund_requests q WHERE q.id=${alias}.source_id AND q.customer_id=?)) OR (${alias}.source_type='failed_delivery_credit' AND EXISTS(SELECT 1 FROM sales_invoices fi WHERE fi.order_id=${alias}.source_id AND fi.customer_id=?)))`,values:[customerId,customerId,customerId,customerId],empty:false};
  }
  private convert(company:Company,amount:number,target:string,at:string,rates:Map<string,object>){
    if(!amount)return 0;
    const result=this.currency.convert(company.id,company.functional_currency,target,amount,at);
    for(const [code,rate] of [[company.functional_currency,result.sourceRate],[target,result.targetRate]] as [string,{numerator:number;denominator:number;effectiveAt:string}][]){
      const key=`${company.id}:${code}:${rate.effectiveAt}`;rates.set(key,{companyId:company.id,currency:code,...rate});
    }
    return result.toAmountMinor;
  }
  private assertCurrency(code:string){
    if(!(this.currency.currencies() as {code:string}[]).some(currency=>currency.code===code))throw new BadRequestException('reportCurrency must be an active ISO currency');
  }
  private validateRange(from:string,to:string){this.validateDate(from);this.validateDate(to);if(from>to)throw new BadRequestException('from must not be later than to');}
  private validateDate(value:string){if(!/^\d{4}-\d{2}-\d{2}$/.test(value)||Number.isNaN(Date.parse(`${value}T00:00:00Z`)))throw new BadRequestException('Valid ISO calendar date is required');}
  private add(a:number,b:number){const result=a+b;if(!Number.isSafeInteger(result))throw new BadRequestException('Report amount exceeds safe integer range');return result;}
}
