import type { DatabaseSync } from 'node:sqlite';
import { accountingDateRange } from './accounting-utils';
import { settingsConflict,settingsHash } from './native-company-settings-journal';
export const taxVersionFields=['enabled','display_mode','price_mode','rounding_mode','rounding_scope','document_scope_json','tax_types_json','tax_treatments_json','jurisdiction_code','account_mapping_json','effective_from','revision','updated_by'];
export const taxRuleFields=['id','company_id','code','name_ar','name_en','tax_type','treatment','scope','rate_bps','base','effective_from','effective_to','output_account_id','input_account_id','payable_account_id','source_reference','approval_status','created_by'];
const fields=(row:Record<string,any>,allowed:string[])=>{if(Object.keys(row).some(k=>!allowed.includes(k)))throw settingsConflict();};
const scopeFields=['id','_company','company_id'];
const text=(v:unknown,max:number,min=0)=>typeof v==='string'&&v.trim()===v&&v.length>=min&&v.length<=max&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v);
const id=(v:unknown):v is string=>text(v,160,1)&&/^[A-Za-z0-9._:-]+$/.test(v as string);
const date=(v:any)=>{if(typeof v!=='string')throw settingsConflict();accountingDateRange(v,v);};
const unique=(list:any,allowed:string[])=>Array.isArray(list)&&list.every(v=>allowed.includes(v))&&new Set(list).size===list.length;
function owned(row:Record<string,any>,company:string){for(const key of ['_company','company_id'])if(row[key]!==undefined&&row[key]!==company)throw settingsConflict();if(row._company!==company)throw settingsConflict();}
export function projectTaxSource(db:DatabaseSync,source:Record<string,any>,company:string,users:Set<string>,definitions:Record<string,any>){
 fields(source,['protocol','companyId','head','versions','rules','audits']);
 if(source.protocol!=='native-company-tax-source-v1'||source.companyId!==company||!Array.isArray(source.versions)||!Array.isArray(source.rules)||!Array.isArray(source.audits)||source.versions.length>100000||source.rules.length>100000||source.audits.length>300000)throw settingsConflict();
 const usedAudits=new Set<string>();
 const audit=(action:string,resource:string,actor:string,expected:any)=>{
  const matches=source.audits.filter((a:any)=>a.action===action&&a.resource_id===resource);
  if(matches.length!==1)throw settingsConflict();const a=matches[0];
  fields(a,['_company','actor_id','action','resource_id','data','at','id']);owned(a,company);
  if(a.id!==action+':'+resource||a.actor_id!==actor||!users.has(actor)||typeof a.at!=='string'||!Number.isFinite(Date.parse(a.at))||settingsHash(a.data)!==settingsHash(expected))throw settingsConflict();
  const day=a.at.slice(0,10);date(day);usedAudits.add(a.id);return a;
 };
 const versions:any[]=[],rules:any[]=[];const dates=new Set<string>(),revisions=new Set<number>(),ruleKeys=new Set<string>(),ruleIds=new Set<string>();
 const validateVersion=(v:Record<string,any>,head=false)=>{
  fields(v,[...scopeFields,'revision','enabled','display_mode','price_mode','rounding_mode','rounding_scope','taxTypes','taxTreatments','jurisdiction_code','document_scope','effective_from','updated_by','immutable']);owned(v,company);
  if(!id(v.id)||!Number.isSafeInteger(v.revision)||v.revision<1||typeof v.enabled!=='boolean'||!['none','summary','line'].includes(v.display_mode)||!['exclusive','inclusive'].includes(v.price_mode)||v.rounding_mode!=='half_up'||v.rounding_scope!=='line'||!unique(v.taxTypes,['vat','gst','sales'])||!unique(v.taxTreatments,['standard','zero_rated','exempt','out_of_scope']))throw settingsConflict();
  if(v.effective_from===null&&head&&v.revision===1&&!v.enabled)return null;
  date(v.effective_from);if(!users.has(v.updated_by)||v.immutable!==true||(!head&&v.id!==company+':'+v.revision))throw settingsConflict();
  const scope=v.document_scope;if(!scope||typeof scope!=='object'||Array.isArray(scope)||Object.entries(scope).some(([k,x])=>!['sales','purchases','payments','income'].includes(k)||typeof x!=='boolean'||(k!=='sales'&&x===true))||(v.enabled&&(scope.sales!==true||v.taxTypes.length!==1)))throw settingsConflict();
  if(v.jurisdiction_code!==undefined&&v.jurisdiction_code!==null&&!text(v.jurisdiction_code,100))throw settingsConflict();
  return {id:v.id,company_id:company,enabled:Number(v.enabled),display_mode:v.display_mode,price_mode:v.price_mode,rounding_mode:v.rounding_mode,rounding_scope:v.rounding_scope,document_scope_json:JSON.stringify(scope),tax_types_json:JSON.stringify(v.taxTypes),tax_treatments_json:JSON.stringify(v.taxTreatments),jurisdiction_code:v.jurisdiction_code??null,account_mapping_json:'{}',effective_from:v.effective_from,revision:v.revision,updated_by:v.updated_by};
 };
 for(const v of source.versions){const p=validateVersion(v);if(!p||dates.has(p.effective_from)||revisions.has(p.revision))throw settingsConflict();dates.add(p.effective_from);revisions.add(p.revision);
  const expected={...v,id:company};const a=audit('tax.sales.settings',v.id,v.updated_by,expected);versions.push({...p,updated_at:a.at});}
 for(const r of source.rules){
  fields(r,[...scopeFields,'code','name_ar','name_en','tax_type','treatment','scope','base','rate_bps','ratePercent','effective_from','effective_to','output_account_id','source_reference','approval_status','created_by','approved_by','approval_reason','immutable']);owned(r,company);
  date(r.effective_from);if(r.effective_to!==null)date(r.effective_to);
  if(!/^[A-Z][A-Z0-9_.-]{1,40}$/.test(r.code)||r.id!==company+':'+r.code+':'+r.effective_from||!id(r.id)||!text(r.name_ar,120,2)||!text(r.name_en,120,2)||!['vat','gst','sales'].includes(r.tax_type)||!['standard','zero_rated','exempt','out_of_scope'].includes(r.treatment)||r.scope!=='sales'||r.base!=='net'||!['draft','approved'].includes(r.approval_status)||!users.has(r.created_by)||!text(r.source_reference,500,2)||(r.effective_to!==null&&r.effective_to<r.effective_from))throw settingsConflict();
  if(['standard','zero_rated'].includes(r.treatment)?!Number.isSafeInteger(r.rate_bps)||r.rate_bps<0||r.rate_bps>10000||(r.treatment==='zero_rated'&&r.rate_bps!==0):r.rate_bps!==null)throw settingsConflict();
  if(r.ratePercent!==(r.rate_bps===null?null:r.rate_bps/100)||!id(r.output_account_id))throw settingsConflict();
  const original=definitions.accounts.find((a:any)=>a.id===r.output_account_id&&a.companyId===company);
  const account=db.prepare("SELECT a.*,c.functional_currency FROM accounts a JOIN companies c ON c.id=a.company_id WHERE a.id=? AND a.company_id=?").get(r.output_account_id,company);
  if(!original||!account||original.type!=='liability'||!original.posting||!original.active||account.account_type!=='liability'||account.is_posting!==1||account.is_active!==1||!original.currencies.includes(account.functional_currency)||!db.prepare('SELECT 1 FROM account_currency_support WHERE company_id=? AND account_id=? AND currency=? AND is_active=1').get(company,r.output_account_id,account.functional_currency))throw settingsConflict();
  const draft={...r,approval_status:'draft'};delete draft.approved_by;delete draft.approval_reason;delete draft.immutable;
  const creation=audit('tax.sales.draft',r.id,r.created_by,draft);
  if(r.approval_status==='approved'){
   if(r.immutable!==true||!users.has(r.approved_by)||!text(r.approval_reason,500,5))throw settingsConflict();
   audit('tax.sales.approved',r.id,r.approved_by,{reason:r.approval_reason,before:draft});
  }else if(r.approved_by!==undefined||r.approval_reason!==undefined||r.immutable===true)throw settingsConflict();
  const key=r.code+'\0'+r.effective_from;if(ruleKeys.has(key)||ruleIds.has(r.id))throw settingsConflict();ruleKeys.add(key);ruleIds.add(r.id);
  rules.push({id:r.id,company_id:company,code:r.code,name_ar:r.name_ar,name_en:r.name_en,tax_type:r.tax_type,treatment:r.treatment,scope:r.scope,rate_bps:r.rate_bps,base:r.base,effective_from:r.effective_from,effective_to:r.effective_to,output_account_id:r.output_account_id,input_account_id:null,payable_account_id:null,source_reference:r.source_reference,approval_status:r.approval_status,created_by:r.created_by,created_at:creation.at});
 }
 if(usedAudits.size!==source.audits.length)throw settingsConflict();
 for(const r of rules.filter(r=>r.approval_status==='approved'))if(rules.some(s=>s.id!==r.id&&s.approval_status==='approved'&&s.code!==r.code&&s.effective_from<=(r.effective_to??'9999-12-31')&&(s.effective_to??'9999-12-31')>=r.effective_from))throw settingsConflict();
 for(const v of versions.filter(v=>v.enabled===1)){
  // Check the original effective date and every rule boundary in its interval.
  const until=versions.filter(x=>x.effective_from>v.effective_from).sort((a,b)=>a.effective_from.localeCompare(b.effective_from))[0]?.effective_from??'9999-12-31';
  const boundaries=new Set<string>([v.effective_from]);for(const r of rules){if(r.effective_from>=v.effective_from&&r.effective_from<until)boundaries.add(r.effective_from);if(r.effective_to&&r.effective_to>='0001-01-01'){const d=new Date(r.effective_to+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+1);const day=d.toISOString().slice(0,10);if(day>=v.effective_from&&day<until)boundaries.add(day);}}
  for(const day of boundaries){const selected=new Map<string,any>();for(const r of [...rules].sort((a,b)=>b.effective_from.localeCompare(a.effective_from)))if(r.approval_status==='approved'&&JSON.parse(v.tax_types_json).includes(r.tax_type)&&(!JSON.parse(v.tax_treatments_json).length||JSON.parse(v.tax_treatments_json).includes(r.treatment))&&r.effective_from<=day&&(r.effective_to===null||r.effective_to>=day))if(!selected.has(r.tax_type+':'+r.code))selected.set(r.tax_type+':'+r.code,r);if(selected.size!==1)throw settingsConflict();}
 }
 let head:any=null;
 if(source.head!==null){if(source.head.id!==company)throw settingsConflict();const projection=validateVersion(source.head,true);if(projection){const match=versions.find(v=>v.revision===projection.revision);if(!match||taxVersionFields.some(k=>match[k]!==(projection as Record<string,any>)[k]))throw settingsConflict();head=match;}else if(versions.length||source.head.revision!==1)throw settingsConflict();}
 else if(versions.length)throw settingsConflict();
 if(head&&versions.some(v=>v.revision>head.revision))throw settingsConflict();
 return {head,versions,rules,source};
}
