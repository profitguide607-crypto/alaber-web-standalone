import { nativeTaxHistory,guardNativeTaxVersionEdit,nativeTaxRuleEvidence } from './native-company-tax-consumer';
import { accountingDateRange, accountingTransaction } from './accounting-utils';
import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database.service';
import { AccountingService } from './accounting.service';
import { CreateTaxRuleDto, TaxTreatment, TaxType, UpdateTaxSettingsDto } from './tax-policy.dto';
export type TaxCalculationScope='sales'|'purchases';
export type TaxCalculationItem={key:string;baseMinor:number};
export type CalculatedTaxLine={itemKey:string;ruleId:string;code:string;nameAr:string;taxType:string;treatment:string;rateBps:number|null;baseMinor:number;taxMinor:number;accountId:string};
export type TaxCalculation={enabled:boolean;revision:number;priceMode:'exclusive'|'inclusive';displayMode:'none'|'summary'|'line';netMinor:number;taxMinor:number;grossMinor:number;lines:CalculatedTaxLine[]};
@Injectable()
export class TaxPolicyService {
  constructor(private readonly store:DatabaseService,private readonly accounting:AccountingService){}
  private get db(){return this.store.database;}
  settings(userId:string,companyId:string){this.accounting.assertCompanyPermission(userId,companyId,'companies:manage');return this.decodeSettings(this.row(companyId));}
  updateSettings(userId:string,companyId:string,input:UpdateTaxSettingsDto){
    this.accounting.assertCompanyPermission(userId,companyId,'companies:manage'); this.date(input.effectiveFrom);
    return accountingTransaction(this.db,()=>{
    const current=this.row(companyId); if(Number(current.revision)!==input.expectedRevision)throw new ConflictException('Tax settings changed; reload before saving'); if(input.effectiveFrom<this.today()) throw new BadRequestException('Tax settings cannot be changed retroactively; use a future effective date');
    const imported=guardNativeTaxVersionEdit(this.db,companyId,input.effectiveFrom);
    this.validateSettings(input);
    const next={enabled:input.enabled??Boolean(current.enabled),display_mode:input.displayMode??current.display_mode,price_mode:input.priceMode??current.price_mode,rounding_mode:input.roundingMode??current.rounding_mode,rounding_scope:input.roundingScope??current.rounding_scope,document_scope_json:JSON.stringify(input.documentScope??this.json(current.document_scope_json,{})),tax_types_json:JSON.stringify(input.taxTypes??this.json(current.tax_types_json,[])),tax_treatments_json:JSON.stringify(input.taxTreatments??this.json(current.tax_treatments_json,[])),jurisdiction_code:input.jurisdictionCode?.trim()??current.jurisdiction_code??null,account_mapping_json:JSON.stringify(input.accountMapping??this.json(current.account_mapping_json,{}))};
    if(next.enabled){
      const types=JSON.parse(next.tax_types_json) as string[],treatments=JSON.parse(next.tax_treatments_json) as string[];
      const rules=(this.db.prepare(`SELECT code,tax_type,treatment,output_account_id FROM tax_rules WHERE company_id=? AND scope='sales' AND approval_status='approved' AND effective_from<=? AND (effective_to IS NULL OR effective_to>=?) ORDER BY effective_from DESC`).all(companyId,input.effectiveFrom,input.effectiveFrom) as any[])
        .filter(r=>types.includes(r.tax_type)&&(!treatments.length||treatments.includes(r.treatment)))
        .filter((r,i,all)=>all.findIndex(other=>other.code===r.code&&other.tax_type===r.tax_type)===i);
      if(rules.length!==1)throw new ConflictException('Enable exactly one eligible approved sales tax rule');
      if(!this.db.prepare("SELECT 1 FROM accounts WHERE id=? AND company_id=? AND is_active=1 AND is_posting=1 AND account_type='liability'").get(rules[0].output_account_id,companyId))throw new ConflictException('Sales tax output account is unavailable');
      if(input.documentScope?.sales!==true)throw new BadRequestException('An enabled sales policy requires sales scope');
    }
    const revision=Number(current.revision)+1;
    this.db.prepare(`INSERT INTO tax_settings_versions(id,company_id,enabled,display_mode,price_mode,rounding_mode,rounding_scope,document_scope_json,tax_types_json,tax_treatments_json,jurisdiction_code,account_mapping_json,effective_from,revision,updated_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(company_id,effective_from) DO UPDATE SET enabled=excluded.enabled,display_mode=excluded.display_mode,price_mode=excluded.price_mode,rounding_mode=excluded.rounding_mode,rounding_scope=excluded.rounding_scope,document_scope_json=excluded.document_scope_json,tax_types_json=excluded.tax_types_json,tax_treatments_json=excluded.tax_treatments_json,jurisdiction_code=excluded.jurisdiction_code,account_mapping_json=excluded.account_mapping_json,revision=excluded.revision,updated_by=excluded.updated_by,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`).run(randomUUID(),companyId,Number(next.enabled),next.display_mode,next.price_mode,next.rounding_mode,next.rounding_scope,next.document_scope_json,next.tax_types_json,next.tax_treatments_json,next.jurisdiction_code,next.account_mapping_json,input.effectiveFrom,revision,userId);
    const head=(imported?this.db.prepare('SELECT * FROM tax_settings_versions WHERE company_id=? AND effective_from=?').get(companyId,input.effectiveFrom):this.db.prepare('SELECT * FROM tax_settings_versions WHERE company_id=? ORDER BY effective_from DESC, revision DESC LIMIT 1').get(companyId)) as any;
    this.db.prepare(`UPDATE tax_settings SET enabled=?,display_mode=?,price_mode=?,rounding_mode=?,rounding_scope=?,document_scope_json=?,tax_types_json=?,tax_treatments_json=?,jurisdiction_code=?,account_mapping_json=?,effective_from=?,revision=?,updated_by=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE company_id=?`).run(head.enabled,head.display_mode,head.price_mode,head.rounding_mode,head.rounding_scope,head.document_scope_json,head.tax_types_json,head.tax_treatments_json,head.jurisdiction_code,head.account_mapping_json,head.effective_from,head.revision,head.updated_by,companyId);
    this.db.prepare(`INSERT INTO tax_settings_audit(id,company_id,actor_user_id,action,before_json,after_json,effective_from) VALUES(?,?,?,?,?,?,?)`).run(randomUUID(),companyId,userId,'tax.settings.updated',JSON.stringify(current),JSON.stringify(head),input.effectiveFrom);
    this.accounting.audit(userId,'tax.settings.updated','tax_settings',companyId,{effectiveFrom:input.effectiveFrom,revision}); return this.decodeSettings(head);
    });
  }
  rules(userId:string,companyId:string){this.accounting.assertCompanyPermission(userId,companyId,'accounting:read');nativeTaxHistory(this.db,companyId);return this.db.prepare('SELECT * FROM tax_rules WHERE company_id=? ORDER BY code,effective_from').all(companyId).map((row:any)=>({...this.decode(row),...nativeTaxRuleEvidence(this.db,companyId,row.id)}));}
  addRule(userId:string,companyId:string,input:CreateTaxRuleDto){
    this.accounting.assertCompanyPermission(userId,companyId,'companies:manage'); this.validateRule(input);
    if(input.approvalStatus!==undefined&&input.approvalStatus!=='draft') throw new BadRequestException('Tax rules can only be created as drafts; approval requires a separate authorized transition');
    if(input.effectiveFrom<this.today()) throw new BadRequestException('Tax rules must start today or later; historical changes require an adjustment document');
    for(const account of [input.outputAccountId,input.inputAccountId,input.payableAccountId].filter((value): value is string=>Boolean(value))) if(!this.db.prepare('SELECT 1 FROM accounts WHERE id=? AND company_id=?').get(account,companyId)) throw new BadRequestException('Tax account must belong to the same company');
    return accountingTransaction(this.db,()=>{
    try{this.db.prepare(`INSERT INTO tax_rules(id,company_id,code,name_ar,name_en,tax_type,treatment,scope,rate_bps,base,effective_from,effective_to,output_account_id,input_account_id,payable_account_id,source_reference,approval_status,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(randomUUID(),companyId,input.code.trim(),input.nameAr.trim(),input.nameEn.trim(),input.taxType,input.treatment,input.scope,input.rateBps??null,input.base,input.effectiveFrom,input.effectiveTo??null,input.outputAccountId??null,input.inputAccountId??null,input.payableAccountId??null,input.sourceReference?.trim()||null,'draft',userId);}catch(error){throw new ConflictException('A tax rule version with this code and effective date already exists');}
    const rule=this.db.prepare('SELECT * FROM tax_rules WHERE company_id=? AND code=? AND effective_from=?').get(companyId,input.code.trim(),input.effectiveFrom) as Record<string,unknown>;
    this.accounting.audit(userId,'tax.rule.created','tax_rule',String(rule.id),{companyId,code:input.code,effectiveFrom:input.effectiveFrom,taxType:input.taxType,treatment:input.treatment}); return this.decode(rule);
    });
  }
  approveSalesRule(userId:string,companyId:string,id:string,reason:string){
    this.accounting.assertCompanyPermission(userId,companyId,'companies:manage');
    this.accounting.assertCompanyPermission(userId,companyId,'accounting:write');
    if(typeof reason!=='string'||reason.trim().length<5||reason.length>500)throw new BadRequestException('Documented approval reason required');
    return accountingTransaction(this.db,()=>{
      const rule=this.db.prepare('SELECT * FROM tax_rules WHERE id=? AND company_id=?').get(id,companyId) as any;
      if(!rule)throw new NotFoundException('Sales tax draft not found');
      if(rule.approval_status==='approved')return this.decode(rule);
      if(rule.approval_status!=='draft'||rule.scope!=='sales'||!['vat','gst','sales'].includes(rule.tax_type)||rule.base!=='net'||rule.treatment==='reverse_charge')throw new ConflictException('Only supported sales tax drafts may be approved');
      if(rule.effective_from<this.today())throw new ConflictException('Expired draft start date; create a current or future version');
      if(!rule.source_reference?.trim())throw new ConflictException('Document the sales tax source before approval');
      const account=this.db.prepare(`SELECT a.id FROM accounts a JOIN companies c ON c.id=a.company_id
        WHERE a.id=? AND a.company_id=? AND a.is_active=1 AND a.is_posting=1 AND a.account_type='liability'
        AND (a.currency_mode='single' OR EXISTS(SELECT 1 FROM account_currency_support s WHERE s.company_id=a.company_id AND s.account_id=a.id AND s.currency=c.functional_currency AND s.is_active=1))`).get(rule.output_account_id,companyId);
      if(!account)throw new ConflictException('An active output tax liability account supporting company currency is required');
      const overlap=this.db.prepare(`SELECT 1 FROM tax_rules WHERE company_id=? AND approval_status='approved' AND scope IN ('sales','all') AND code<>?
        AND effective_from<=COALESCE(?,'9999-12-31') AND COALESCE(effective_to,'9999-12-31')>=?`).get(companyId,rule.code,rule.effective_to,rule.effective_from);
      if(overlap)throw new ConflictException('Overlapping different sales tax codes require a separate supported tax allocation contract');
      this.db.prepare("UPDATE tax_rules SET approval_status='approved' WHERE id=? AND company_id=? AND approval_status='draft'").run(id,companyId);
      this.accounting.audit(userId,'tax.sales_rule.approved','tax_rule',id,{companyId,reason:reason.trim(),before:rule});
      return this.decode(this.db.prepare('SELECT * FROM tax_rules WHERE id=? AND company_id=?').get(id,companyId));
    });
  }
  calculate(companyId:string,scope:TaxCalculationScope,asOf:string,items:TaxCalculationItem[]):TaxCalculation{
    if(items.some(i=>!Number.isSafeInteger(i.baseMinor)||i.baseMinor<0)||!Number.isSafeInteger(items.reduce((n,i)=>n+i.baseMinor,0)))throw new BadRequestException('Safe non-negative tax bases required');
    this.date(asOf); const head=this.row(companyId); const settings=this.versionAt(companyId,asOf); const priceMode=settings?.price_mode==='inclusive'?'inclusive':'exclusive'; const empty={enabled:false,revision:Number(settings?.revision??head.revision),priceMode,displayMode:settings?.display_mode??'none',netMinor:items.reduce((n,i)=>n+i.baseMinor,0),taxMinor:0,grossMinor:items.reduce((n,i)=>n+i.baseMinor,0),lines:[]} as TaxCalculation;
    if(!settings||settings.enabled!==1) return empty;
    if(settings.rounding_mode!=='half_up'||settings.rounding_scope!=='line') throw new ConflictException('Tax calculation supports only half_up rounding at line scope; update the policy before calculating');
    const documentScope=this.json(settings.document_scope_json,{}) as Record<string,boolean>; if(documentScope[scope]!==true) return empty;
    const types=new Set(this.json(settings.tax_types_json,[]) as string[]); if(!types.size) throw new ConflictException('Enabled sales tax has no selected tax type');
    const treatments=new Set(this.json(settings.tax_treatments_json,[]) as string[]);
    const rules=this.db.prepare(`SELECT * FROM tax_rules WHERE company_id=? AND approval_status='approved' AND scope IN (?, 'all')
      AND effective_from<=? AND (effective_to IS NULL OR effective_to>=?) ORDER BY code,effective_from DESC`).all(companyId,scope,asOf,asOf) as any[];
    const selected=rules.filter(rule=>types.has(rule.tax_type)).filter(rule=>!treatments.size||treatments.has(rule.treatment)).filter((rule,index,array)=>array.findIndex(other=>other.code===rule.code&&other.tax_type===rule.tax_type)===index);
    if(scope==='sales'&&selected.length!==1)throw new ConflictException('Enabled sales tax requires exactly one eligible rule; review policy');
    const lines:CalculatedTaxLine[]=[]; let netMinor=0,taxMinor=0;
    for(const item of items){
      if(!Number.isSafeInteger(item.baseMinor)||item.baseMinor<0) throw new BadRequestException('Tax base must be a non-negative minor-unit integer');
      let itemTax=0;
      for(const rule of selected){
        const rate=Number(rule.rate_bps??0),tax=rule.treatment==='standard'||rule.treatment==='zero_rated'||rule.treatment==='reverse_charge'
          ? settings.price_mode==='inclusive' ? this.roundedTax(item.baseMinor,rate,10000+rate) : this.roundedTax(item.baseMinor,rate,10000) : 0;
        const accountId=this.taxAccount(companyId,scope,rule,settings); if(!accountId) throw new ConflictException(`Tax rule ${rule.code} has no linked ledger account`);
        lines.push({itemKey:item.key,ruleId:rule.id,code:rule.code,nameAr:rule.name_ar,taxType:rule.tax_type,treatment:rule.treatment,rateBps:rule.rate_bps,baseMinor:item.baseMinor,taxMinor:tax,accountId}); itemTax+=tax;
      }
      if(!Number.isSafeInteger(itemTax)||itemTax<0)throw new ConflictException('Unsafe tax sum');
      const itemNet=settings.price_mode==='inclusive'?item.baseMinor-itemTax:item.baseMinor;
      if(itemNet<0)throw new ConflictException('Inclusive tax rules exceed the base; review policy'); netMinor+=itemNet; taxMinor+=itemTax;
    }
    if(!Number.isSafeInteger(netMinor)||!Number.isSafeInteger(taxMinor)||!Number.isSafeInteger(netMinor+taxMinor))throw new ConflictException('Unsafe tax document totals');
    return {enabled:true,revision:Number(settings.revision),priceMode,displayMode:settings.display_mode,netMinor,taxMinor,grossMinor:settings.price_mode==='inclusive'?items.reduce((n,i)=>n+i.baseMinor,0):netMinor+taxMinor,lines};
  }
  private roundedTax(base:number,rate:number,denominator:number){
    if(!Number.isSafeInteger(rate)||rate<0||rate>10000||!Number.isSafeInteger(denominator)||denominator<1)throw new ConflictException('Invalid approved tax rate');
    const product=BigInt(base)*BigInt(rate),den=BigInt(denominator);
    const value=Number((product*2n+den)/(2n*den));
    if(!Number.isSafeInteger(value))throw new ConflictException('Unsafe tax amount');return value;
  }
  private row(companyId:string){nativeTaxHistory(this.db,companyId);const row=this.db.prepare('SELECT * FROM tax_settings WHERE company_id=?').get(companyId) as any;if(!row)throw new NotFoundException('Tax settings not found');return row;}
  private versionAt(companyId:string,asOf:string){return this.db.prepare('SELECT * FROM tax_settings_versions WHERE company_id=? AND effective_from<=? ORDER BY effective_from DESC, revision DESC LIMIT 1').get(companyId,asOf) as any;}
  private decode(row:any){return {...row,enabled:row.enabled===1,ratePercent:row.rate_bps===null?null:row.rate_bps/100,documentScope:row.document_scope_json?this.json(row.document_scope_json,{}):undefined,taxTypes:row.tax_types_json?this.json(row.tax_types_json,[]):undefined,taxTreatments:row.tax_treatments_json?this.json(row.tax_treatments_json,[]):undefined,accountMapping:row.account_mapping_json?this.json(row.account_mapping_json,{}):undefined};}
  private decodeSettings(row:any){return this.decode(row);}
  private taxAccount(companyId:string,scope:TaxCalculationScope,rule:any,settings:any){
    const mapping=JSON.parse(settings.account_mapping_json||'{}') as any;
    const scoped=mapping[rule.tax_type]??mapping[scope]??mapping;
    const mapped=scope==='sales'?(scoped.outputAccountId??scoped.output_account_id):(scoped.inputAccountId??scoped.input_account_id);
    if(mapped&&this.db.prepare('SELECT 1 FROM accounts WHERE id=? AND company_id=? AND is_posting=1 AND is_active=1').get(mapped,companyId)) return mapped;
    const id=scope==='sales'?rule.output_account_id:rule.input_account_id;
    if(id){if(!this.db.prepare('SELECT 1 FROM accounts WHERE id=? AND company_id=? AND is_posting=1 AND is_active=1').get(id,companyId)) throw new ConflictException(`Tax rule ${rule.code} points to an inactive or non-posting ledger account`);return id;}
    const row=this.db.prepare('SELECT id FROM accounts WHERE company_id=? AND system_key=?').get(companyId,scope==='sales'?'tax:output':'tax:input') as {id:string}|undefined; return row?.id??null;
  }
  private validateRule(input:CreateTaxRuleDto){if(!/^[A-Z][A-Z0-9_.-]{1,40}$/.test(input.code))throw new BadRequestException('Tax rule code must be uppercase and stable');if(input.nameAr.trim().length<2||input.nameEn.trim().length<2)throw new BadRequestException('Tax rule names are required');if(input.treatment!=='exempt'&&input.treatment!=='out_of_scope'&&(input.rateBps===undefined||!Number.isInteger(input.rateBps)||input.rateBps<0||input.rateBps>10000))throw new BadRequestException('A valid rate in basis points is required');this.date(input.effectiveFrom);if(input.effectiveTo)this.date(input.effectiveTo);if(input.effectiveTo&&input.effectiveTo<input.effectiveFrom)throw new BadRequestException('Tax rule end date must not precede start date');}
  private date(value:string){accountingDateRange(value,value);}
  private today(){return new Date().toISOString().slice(0,10);}
  private json(value:string|undefined,fallback:unknown){try{return value?JSON.parse(value):fallback;}catch{return fallback;}}
  private validateSettings(input:UpdateTaxSettingsDto){
    if(input.documentScope&&Object.entries(input.documentScope).some(([key,value])=>!['sales','purchases','payments','income'].includes(key)||typeof value!=='boolean'))throw new BadRequestException('Invalid document scope');
    if(input.documentScope&&Object.entries(input.documentScope).some(([key,value])=>key!=='sales'&&value))throw new BadRequestException('This configuration supports sales tax only');
    if(input.taxTypes?.some(t=>!['vat','gst','sales'].includes(t)))throw new BadRequestException('Only sales tax types may be configured here');
    if(input.accountMapping&&Object.keys(input.accountMapping).length)throw new BadRequestException('Use the approved sales rule output account; alternate mappings are not supported');
    const types:TaxType[]=['vat','gst','sales','withholding','income','corporate','excise','customs'];
    const treatments:TaxTreatment[]=['standard','zero_rated','exempt','out_of_scope','reverse_charge'];
    if(input.taxTypes?.some(type=>!types.includes(type))) throw new BadRequestException('Unknown tax type');
    if(input.taxTreatments?.some(treatment=>!treatments.includes(treatment))) throw new BadRequestException('Unknown tax treatment');
    if(input.roundingMode!==undefined&&input.roundingMode!=='half_up') throw new BadRequestException('Only half_up tax rounding is currently supported');
    if(input.roundingScope!==undefined&&input.roundingScope!=='line') throw new BadRequestException('Only line-scope tax rounding is currently supported');
    if(input.jurisdictionCode!==undefined&&(input.jurisdictionCode.trim().length>100)) throw new BadRequestException('Jurisdiction code is too long');
  }
}
