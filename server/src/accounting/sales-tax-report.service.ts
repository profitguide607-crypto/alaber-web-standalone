import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database.service';
import { AccountingService } from './accounting.service';
import { CostCenterService } from './cost-centers.service';
import { accountingDateRange } from './accounting-utils';

type Doc = {id:string;number:string;entry:string|null;kind:string;net:number;discount:number;tax:number;review:boolean};
type Entry = {id:string;occurred_at:string;currency:string;source_type:string|null;source_id:string|null;reverses_entry_id:string|null};
/** Read-only ledger reconciliation, NOT a country's statutory filing or a payment settlement. */
@Injectable()
export class SalesTaxReportService {
  constructor(private readonly store:DatabaseService,private readonly accounting:AccountingService,
    private readonly centers:CostCenterService){}
  private get db(){return this.store.database;}
  private amount(n:number){if(!Number.isSafeInteger(n))throw new BadRequestException('Tax report exceeds exact minor-unit range');return n;}
  private sum(a:number,b:number){
    this.amount(a);this.amount(b);const exact=BigInt(a)+BigInt(b);
    if(exact>BigInt(Number.MAX_SAFE_INTEGER)||exact<-BigInt(Number.MAX_SAFE_INTEGER))throw new BadRequestException('Tax report exceeds exact minor-unit range');
    return Number(exact);
  }

  report(actor:string,companies:string[],from:string,to:string,currency:string,costCenter?:string,customer?:string){
    accountingDateRange(from,to);
    if(!/^[A-Z]{3}$/.test(currency)||!companies.length||companies.length>20||new Set(companies).size!==companies.length)
      throw new BadRequestException('Provide 1–20 unique companies and a currency');
    if(costCenter||customer)throw new BadRequestException('Sales tax reconciliation requires full company scope without customer/cost-center filters');
    // Authorize every company before reading any financial documents.
    for(const company of companies){
      this.accounting.assertCompanyPermission(actor,company,'reports:read');
      this.centers.assertCompanyWide(actor,company);
      const owner=this.db.prepare('SELECT functional_currency FROM companies WHERE id=? AND is_active=1').get(company) as {functional_currency:string}|undefined;
      if(owner?.functional_currency!==currency)throw new BadRequestException('Tax reconciliation uses each company functional currency; select companies with the same currency');
    }
    const rows:Record<string,unknown>[]=[],contexts:Record<string,unknown>[]=[];
    let expectedTaxMinor=0,ledgerTaxMinor=0,netSalesMinor=0,discountMinor=0,unclassifiedEntries=0,reviewRequiredEntries=0;
    for(const company of companies){
      const owner=this.db.prepare('SELECT code,functional_currency FROM companies WHERE id=?').get(company) as {code:string;functional_currency:string};
      contexts.push({companyId:company,companyCode:owner.code,functionalCurrency:owner.functional_currency});
      const documents=new Map<string,Doc>();
      const invoices=this.db.prepare(`SELECT i.id,i.invoice_number,i.journal_entry_id,i.order_id,i.net_subtotal_minor,i.discount_minor,i.tax_total_minor,
        p.recognized_at,p.recognition_journal_id,p.order_id AS deferred_order,
        (SELECT count(*) FROM sales_invoice_tax_lines t WHERE t.invoice_id=i.id AND t.tax_type<>'sales') AS other_tax_count
        FROM sales_invoices i LEFT JOIN order_recognition_policies p ON p.order_id=i.order_id AND p.company_id=i.company_id
        WHERE i.company_id=?`).all(company) as unknown as {id:string;invoice_number:string;journal_entry_id:string|null;order_id:string;net_subtotal_minor:number;discount_minor:number;tax_total_minor:number;recognized_at:string|null;recognition_journal_id:string|null;deferred_order:string|null;other_tax_count:number}[];
      for(const i of invoices){
        const entry=i.deferred_order?i.recognition_journal_id:i.journal_entry_id;
        if(!entry){
          if(!i.deferred_order||i.recognized_at)throw new BadRequestException('Invoice recognition journal requires reconciliation');
          continue; // Deferred invoices have no output tax until receipt recognition.
        }
        if(documents.has(entry))throw new BadRequestException('Multiple invoices share a recognition journal');
        documents.set(entry,{id:i.id,number:i.invoice_number,entry,kind:'invoice',net:i.net_subtotal_minor,
          discount:i.discount_minor,tax:i.tax_total_minor,review:i.other_tax_count>0});
      }
      const returns=this.db.prepare(`SELECT r.id,r.return_number,r.journal_entry_id,r.amount_minor,i.tax_price_mode,
        COALESCE((SELECT sum(l.amount_minor) FROM sales_return_lines l WHERE l.sales_return_id=r.id),0) AS net,
        (SELECT count(*) FROM sales_invoice_tax_lines t WHERE t.invoice_id=i.id AND t.tax_type<>'sales') AS other_tax_count
        FROM sales_returns r JOIN sales_invoices i ON i.id=r.invoice_id AND i.company_id=r.company_id WHERE r.company_id=?`)
        .all(company) as {id:string;return_number:string;journal_entry_id:string;amount_minor:number;tax_price_mode:string|null;net:number;other_tax_count:number}[];
      for(const r of returns)documents.set(r.journal_entry_id,{id:r.id,number:r.return_number,entry:r.journal_entry_id,kind:'return',
        net:-r.net,discount:0,tax:-this.sum(r.amount_minor,-r.net),review:!r.tax_price_mode||r.amount_minor<r.net||r.other_tax_count>0});
      for(const doc of documents.values()){
        const header=this.db.prepare('SELECT company_id,currency,status FROM journal_entries WHERE id=?').get(doc.entry) as {company_id:string;currency:string;status:string}|undefined;
        if(!header||header.company_id!==company||header.currency!==currency||header.status!=='posted')
          throw new BadRequestException('Tax document has no matching posted recognition journal');
      }
      // Historical snapshot account IDs remain included even if the current policy/account is disabled.
      const accounts=this.db.prepare(`SELECT DISTINCT a.id FROM accounts a WHERE a.company_id=? AND (
        a.system_key='tax:output' OR EXISTS(SELECT 1 FROM tax_rules r WHERE r.company_id=a.company_id AND r.output_account_id=a.id)
        OR EXISTS(SELECT 1 FROM sales_invoice_tax_lines t JOIN sales_invoices i ON i.id=t.invoice_id
          WHERE i.company_id=a.company_id AND t.account_id=a.id))`).all(company) as {id:string}[];
      const accountIds=new Set(accounts.map(a=>a.id));
      const entries=this.db.prepare(`SELECT id,occurred_at,currency,source_type,source_id,
        (SELECT original_entry_id FROM journal_reversals r WHERE r.reversal_entry_id=journal_entries.id) AS reverses_entry_id FROM journal_entries
        WHERE company_id=? AND status='posted' AND date(occurred_at) BETWEEN ? AND ? ORDER BY occurred_at,id`).all(company,from,to) as Entry[];
      const lines=this.db.prepare(`SELECT l.journal_entry_id,l.account_id,l.debit_minor,l.credit_minor FROM journal_lines l
        JOIN journal_entries e ON e.id=l.journal_entry_id AND e.company_id=l.company_id
        WHERE e.company_id=? AND e.status='posted' AND date(e.occurred_at) BETWEEN ? AND ?`).all(company,from,to) as
        {journal_entry_id:string;account_id:string;debit_minor:number;credit_minor:number}[];
      const actual=new Map<string,number>();
      for(const l of lines)if(accountIds.has(l.account_id))actual.set(l.journal_entry_id,this.sum(actual.get(l.journal_entry_id)??0,this.sum(l.credit_minor,-l.debit_minor)));
      for(const e of entries){
        let doc=documents.get(e.id);
        if(!doc&&e.reverses_entry_id){
          const original=documents.get(e.reverses_entry_id);
          if(original)doc={...original,entry:e.id,kind:'reversal',net:-original.net,discount:-original.discount,tax:-original.tax};
        }
        const value=actual.get(e.id)??0;
        if(!doc&&!actual.has(e.id))continue;
        if(e.currency!==currency)throw new BadRequestException('Tax ledger currency requires reconciliation');
        if(!doc){unclassifiedEntries++;doc={id:e.source_id??e.id,number:e.id,entry:e.id,kind:'unclassified',net:0,discount:0,tax:0,review:true};}
        if(doc.review)reviewRequiredEntries++;
        const difference=this.sum(value,-doc.tax);
        rows.push({companyId:company,code:doc.number,nameAr:owner.code,nameEn:owner.code,documentId:doc.id,
          entryId:e.id,occurredAt:e.occurred_at,documentType:doc.kind,currency,
          netSalesMinor:this.amount(doc.net),discountMinor:this.amount(doc.discount),expectedTaxMinor:this.amount(doc.tax),
          ledgerTaxMinor:value,reconciliationDifferenceMinor:difference,reviewRequired:doc.review,
          reconciled:!doc.review&&difference===0});
        expectedTaxMinor=this.sum(expectedTaxMinor,doc.tax);ledgerTaxMinor=this.sum(ledgerTaxMinor,value);
        netSalesMinor=this.sum(netSalesMinor,doc.net);discountMinor=this.sum(discountMinor,doc.discount);
      }
    }
    return {from,to,reportCurrency:currency,source:'posted_tax_ledger_and_immutable_documents',basis:'recognition_journal_date',
      statutoryFiling:false,acceptanceCertified:false,hasActivity:rows.length>0,scope:'company_wide',rows,companies:contexts,
      totals:{netSalesMinor,discountMinor,expectedTaxMinor,ledgerTaxMinor,reconciliationDifferenceMinor:this.sum(ledgerTaxMinor,-expectedTaxMinor),
        unclassifiedEntries,reviewRequiredEntries,reconciled:rows.every(r=>r.reconciled===true)}};
  }
}
