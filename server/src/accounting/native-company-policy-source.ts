import type { DatabaseSync } from 'node:sqlite';
import { ConflictException, BadRequestException } from '@nestjs/common';
import { accountingDateRange } from './accounting-utils';
import { nativeIdentityReconcileState } from '../auth/native-identity-reconcile-state';
import { currentNativeDefinitionManifest } from '../auth/native-definition-reconcile-storage';
import { nativePlanHash } from '../auth/native-permission-plan';
export const policyConflict=()=>new ConflictException('native_company_policy_fresh_review_required');
export const policyPurposes={inventory_variance_account_id:'inventory_variance',rounding_account_id:'rounding',stock_adjustment_account_id:'stock_adjustment'} as const;
export const policyMappingFields=[...Object.keys(policyPurposes),'cost_mapping_revision','cost_mappings_approved_by','cost_mappings_reason','cost_mappings_approved_at','defaults_origin'];
const sourceKeys=['id','_company','_scope','company_id','local_only','revision','fiscal_starts_on','fiscal_ends_on','accounting_basis','inventory_method',...policyMappingFields];
const hex=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const id=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z0-9._:-]{1,160}$/.test(x);
const text=(x:unknown,max:number,multiline=false)=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=max&&!(multiline?/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/:/[\u0000-\u001f\u007f]/).test(x);
export type PolicyCommand={protocol:string;workspaceId:string;ownerId:string;identity:unknown;identityRequestHash:string;companyId:string;source:Record<string,unknown>;sourceHasHistory:boolean;challenge:string;review1?:Record<string,unknown>;review2?:Record<string,unknown>;preflight?:Record<string,unknown>;chunkIndex?:number;approved?:true};
export function parsePolicyCommand(body:unknown,workspace:string){
 if(!body||typeof body!=='object'||Array.isArray(body))throw new BadRequestException('native_company_policy_command_invalid');
 const c=body as PolicyCommand,phase=c.protocol?.replace('native-company-policy-','').replace('-v1','');
 const keys=['protocol','workspaceId','ownerId','identity','identityRequestHash','companyId','source','sourceHasHistory','challenge',...(phase==='review1'?[]:['review1']),...(['review-page','prepare','commit'].includes(phase)?['review2']:[]),...(phase==='review-page'?['chunkIndex']:[]),...(phase==='commit'?['preflight','approved']:[])];
 if(!['review1','review2','review-page','prepare','commit'].includes(phase)||c.protocol!==`native-company-policy-${phase}-v1`||Object.keys(c).sort().join(',')!==keys.sort().join(',')||c.workspaceId!==workspace||!id(c.ownerId)||!id(c.companyId)||!hex(c.identityRequestHash)||!hex(c.challenge)||typeof c.sourceHasHistory!=='boolean'||!c.source||typeof c.source!=='object'||Array.isArray(c.source)||Buffer.byteLength(JSON.stringify(body))>1024*1024||(phase==='commit'&&c.approved!==true))throw policyConflict();
 return {c,phase};
}
export function validatePolicySource(source:Record<string,unknown>,company:string){
 if(Object.keys(source).some(k=>!sourceKeys.includes(k))||Buffer.byteLength(JSON.stringify(source))>16384||source.company_id!==company||!Number.isSafeInteger(source.revision)||(source.revision as number)<1||source.accounting_basis!=='accrual'||source.inventory_method!=='weighted_average')throw policyConflict();
 for(const key of ['id','_company','_scope'])if(source[key]!==undefined&&source[key]!==company)throw policyConflict();
 if(source.local_only!==undefined&&source.local_only!==true&&source.local_only!==1)throw policyConflict();
 if(typeof source.fiscal_starts_on!=='string'||typeof source.fiscal_ends_on!=='string')throw policyConflict();
 const range=accountingDateRange(source.fiscal_starts_on,source.fiscal_ends_on),[y,m,d]=range.from.split('-').map(Number);
 const anniversary=new Date(Date.UTC(y+1,m-1,Math.min(d,new Date(Date.UTC(y+1,m,0)).getUTCDate())));anniversary.setUTCDate(anniversary.getUTCDate()-1);
 if(anniversary.toISOString().slice(0,10)!==range.to)throw policyConflict();
 const ids:string[]=[];
 for(const key of Object.keys(policyPurposes)){const value=source[key];if(value!==undefined&&value!==null){if(!id(value))throw policyConflict();ids.push(value);}}
 if(new Set(ids).size!==ids.length)throw policyConflict();
 const evidence=source.cost_mapping_revision!==undefined||source.cost_mappings_approved_by!==undefined||source.cost_mappings_reason!==undefined||source.cost_mappings_approved_at!==undefined;
 if(ids.length||evidence){
  if(!Number.isSafeInteger(source.cost_mapping_revision)||(source.cost_mapping_revision as number)<1||!id(source.cost_mappings_approved_by)||!text(source.cost_mappings_reason,1000,true)||(source.cost_mappings_reason as string).length<10||typeof source.cost_mappings_approved_at!=='string'||!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?Z$/.test(source.cost_mappings_approved_at)||!Number.isFinite(Date.parse(source.cost_mappings_approved_at)))throw policyConflict();
 }
 if(typeof source.cost_mappings_approved_at==='string'){const day=source.cost_mappings_approved_at.slice(0,10);accountingDateRange(day,day);}
 if(source.defaults_origin!==undefined&&!text(source.defaults_origin,160))throw policyConflict();
 return {configured:ids.length===3,partial:ids.length>0&&ids.length<3};
}
export function reviewPolicySource(db:DatabaseSync,c:PolicyCommand){
 const users=JSON.parse((c.identity as {manifestJson:string}).manifestJson).users as Array<{id:string}>;
 const identity=nativeIdentityReconcileState(db,{...c,targets:users.map(u=>u.id).sort()});if(identity.changedUsers)throw policyConflict();
 const flags=validatePolicySource(c.source,c.companyId),manifest=currentNativeDefinitionManifest(db,c.workspaceId);
 if(manifest.ownerId!==c.ownerId||!manifest.companies.some((v:any)=>v.id===c.companyId&&v.active))throw policyConflict();
 const company=db.prepare('SELECT id,is_active,functional_currency FROM companies WHERE id=?').get(c.companyId);
 if(!company||company.functional_currency!==manifest.companies.find((v:any)=>v.id===c.companyId)?.functionalCurrency||company.is_active!==1||typeof company.functional_currency!=='string'||!/^[A-Z]{3}$/.test(company.functional_currency))throw policyConflict();
 const actor=c.source.cost_mappings_approved_by;
 if(actor!==undefined&&actor!=='system:neutral_defaults_v1'&&!users.some(u=>u.id===actor))throw policyConflict();
 const accounts=[];
 for(const [field,purpose] of Object.entries(policyPurposes)){
  const accountId=c.source[field];if(accountId===undefined||accountId===null)continue;
  const original=manifest.accounts.find((a:any)=>a.id===accountId&&a.companyId===c.companyId);
  const row=db.prepare('SELECT * FROM accounts WHERE id=? AND company_id=?').get(accountId as string,c.companyId);
  const role=original?.source?.role??'';
  if(!original||!row||original.type!=='expense'||original.normalBalance!=='debit'||!original.posting||!original.active||(role!==''&&role!==purpose)||!original.currencies.includes(company.functional_currency)||row.account_type!=='expense'||row.normal_balance!=='debit'||row.is_posting!==1||row.is_active!==1||row.code!==original.code||!db.prepare('SELECT 1 FROM account_currency_support WHERE account_id=? AND currency=? AND is_active=1').get(accountId as string,company.functional_currency))throw policyConflict();
  accounts.push({field,account_id:accountId,code:row.code,name_ar:row.name_ar,name_en:row.name_en,purpose,currency:company.functional_currency});
 }
 return {flags,accounts,sourceHash:nativePlanHash({source:c.source,history:c.sourceHasHistory,definitions:nativePlanHash(manifest),company,accounts}),reviewer:'native-company-policy-source-and-account-contract-v1'};
}
