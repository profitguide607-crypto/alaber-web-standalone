import { Body, Controller, Get, Injectable, Param, Patch, Req, UseGuards, ConflictException } from '@nestjs/common';
import { IsIn, IsInt, IsString, IsOptional, MaxLength, Matches, Min } from 'class-validator';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { DatabaseService } from '../database.service';
import { nativePolicyMappings } from './native-company-policy-journal';
import { policyPurposes,policyConflict } from './native-company-policy-source';
import { AccountingService } from './accounting.service';
import { accountingDateRange, accountingTransaction } from './accounting-utils';

export class CompanyPolicyDto {
 @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) fiscalStartsOn!:string;
 @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) fiscalEndsOn!:string;
 @IsIn(['accrual']) accountingBasis!:'accrual';
 @IsIn(['weighted_average']) inventoryMethod!:'weighted_average';
 @IsInt() @Min(0) expectedRevision!:number;
 @IsOptional() @IsString() @MaxLength(160) inventory_variance_account_id?:string;
 @IsOptional() @IsString() @MaxLength(160) rounding_account_id?:string;
 @IsOptional() @IsString() @MaxLength(160) stock_adjustment_account_id?:string;
 @IsOptional() @IsString() @MaxLength(1000) costMappingsReason?:string;
}
@Injectable()
export class CompanyPolicyService {
 constructor(private readonly store:DatabaseService,private readonly accounting:AccountingService){}
 private get db(){return this.store.database;}
 get(user:string,company:string){
  this.accounting.assertCompanyPermission(user,company,'companies:manage');
  const current=this.db.prepare('SELECT * FROM company_accounting_policies WHERE company_id=?').get(company)
   ?? {company_id:company,accounting_basis:'accrual',inventory_method:'weighted_average',revision:0,fiscal_starts_on:null,fiscal_ends_on:null};
  return {...current,...nativePolicyMappings(this.db,company,current)};
 }
 update(user:string,company:string,body:CompanyPolicyDto){
  this.accounting.assertCompanyPermission(user,company,'companies:manage');
  this.accounting.assertCompanyPermission(user,company,'accounting:write');
  const range=accountingDateRange(body.fiscalStartsOn,body.fiscalEndsOn);
  // Anniversary less one day, clamped for a 29-Feb start in the next year.
  const [y,m,d]=range.from.split('-').map(Number);
  const last=new Date(Date.UTC(y+1,m,0)).getUTCDate();
  const anniversary=new Date(Date.UTC(y+1,m-1,Math.min(d,last)));
  anniversary.setUTCDate(anniversary.getUTCDate()-1);
  if(anniversary.toISOString().slice(0,10)!==range.to) throw new ConflictException('Fiscal year must span exactly 12 calendar months');
  return accountingTransaction(this.db,()=>{
   const current=this.get(user,company) as any;
   // Never silently discard requested cost mappings or fabricate a new mapping
   // approval from the ordinary fiscal PATCH. Exact remapping uses owner review.
   for(const key of Object.keys(policyPurposes) as Array<keyof typeof policyPurposes>){
    if(Object.prototype.hasOwnProperty.call(body,key)&&(body[key]??null)!==(current[key]??null))throw policyConflict();
   }
   if(Number(current.revision)!==body.expectedRevision) throw new ConflictException('Accounting policy changed; reload before saving');
   const used=this.db.prepare(`SELECT 1 FROM journal_entries WHERE company_id=? AND status='posted'
     UNION ALL SELECT 1 FROM fiscal_periods WHERE company_id=? AND status='closed' LIMIT 1`).get(company,company);
   const changed=current.fiscal_starts_on!==range.from||current.fiscal_ends_on!==range.to;
   if(used&&Number(current.revision)>0&&changed) throw new ConflictException('Used fiscal anchor is locked; an audited migration is required');
   this.db.prepare(`INSERT INTO company_accounting_policies(company_id,fiscal_starts_on,fiscal_ends_on,accounting_basis,inventory_method,revision,updated_by)
    VALUES(?,?,?,'accrual','weighted_average',?,?) ON CONFLICT(company_id) DO UPDATE SET fiscal_starts_on=excluded.fiscal_starts_on,
    fiscal_ends_on=excluded.fiscal_ends_on,revision=excluded.revision,updated_by=excluded.updated_by,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
    .run(company,range.from,range.to,Number(current.revision)+1,user);
   this.accounting.audit(user,'accounting.policy.updated','company_accounting_policy',company,{before:current,after:body});
   return this.get(user,company);
  });
 }
}
@Controller('companies/:companyId/accounting-policy')
@UseGuards(AccessTokenGuard)
export class CompanyPolicyController {
 constructor(private readonly policy:CompanyPolicyService){}
 @Get() get(@Req() req:{userId:string},@Param('companyId') company:string){return this.policy.get(req.userId,company);}
 @Patch() update(@Req() req:{userId:string},@Param('companyId') company:string,@Body() body:CompanyPolicyDto){return this.policy.update(req.userId,company,body);}
}
