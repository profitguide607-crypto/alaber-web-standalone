import type { DatabaseSync } from 'node:sqlite';
import { nativeIdentityReconcileState } from '../auth/native-identity-reconcile-state';
import { currentNativeDefinitionManifest } from '../auth/native-definition-reconcile-storage';
import { projectCompanyProfile } from './native-company-profile-projection';
import { projectTaxSource,taxRuleFields,taxVersionFields } from './native-company-tax-source';
import { settingsConflict,settingsHash,settingsHistory,type SettingsKind } from './native-company-settings-journal';
export type SettingsContext={workspaceId:string;companyId:string;ownerId:string;identity:unknown;identityRequestHash:string;kind:SettingsKind;challenge?:string};
export function settingsOwner(db:DatabaseSync,c:SettingsContext){
 const users=JSON.parse((c.identity as {manifestJson:string}).manifestJson).users as Array<{id:string}>;
 const identity=nativeIdentityReconcileState(db,{...c,targets:users.map(u=>u.id).sort(),challenge:c.challenge??''});if(identity.changedUsers)throw settingsConflict();
 const definitions=currentNativeDefinitionManifest(db,c.workspaceId),company=definitions.companies.find((v:any)=>v.id===c.companyId);
 const row=db.prepare('SELECT id,code,is_active,functional_currency FROM companies WHERE id=?').get(c.companyId);
 if(definitions.ownerId!==c.ownerId||!company?.active||!row||row.is_active!==1||row.code!==company.code||row.functional_currency!==company.functionalCurrency)throw settingsConflict();
 return {users:new Set(users.map(u=>u.id)),definitions,company};
}
const equal=(a:unknown,b:unknown)=>settingsHash(a)===settingsHash(b);
export function companySettingsState(db:DatabaseSync,c:SettingsContext,source:Record<string,any>){
 const authority=settingsOwner(db,c),journal=settingsHistory(db,c.workspaceId,c.companyId,c.kind),deltas:any[]=[],writes:any[]=[];
 let extra:Record<string,unknown>={},projection:any;
 if(c.kind==='profile'){
  projection=projectCompanyProfile(source,c.companyId);
  // Company identity/structure remains canonical and bound to the definitions.
  for(const [key,value] of Object.entries(source.company))if(['code','functional_currency','currency','is_active','local_only','id'].includes(key)){
   if(key==='code'&&value!==authority.company.code)throw settingsConflict();
   if(['functional_currency','currency'].includes(key)&&value!==authority.company.functionalCurrency)throw settingsConflict();
   if(key==='is_active'&&value!==true&&value!==1)throw settingsConflict();
  }
  const current=db.prepare('SELECT name_ar,name_en,address_line,city,country_code,logo_url FROM companies WHERE id=?').get(c.companyId)!;
  for(const field of ['name_ar','name_en','address_line','city','country_code'])if(Object.hasOwn(projection,field)&&current[field]!==projection[field]){
   deltas.push({kind:'profile',id:c.companyId,field,before:current[field],after:projection[field]});writes.push({field,value:projection[field]});
  }
  const logo=Object.hasOwn(projection,'logo_url')?projection.logo_url:undefined;
  const deferred=logo!==undefined&&logo!==current.logo_url;
  extra={definition_company_before_hash:settingsHash(authority.company),logo_reference_deferred:deferred};
  if(!journal.latest||!equal(journal.latest.source,source))deltas.push({kind:'profile',id:c.companyId,field:'source_attestation',before:journal.latest?settingsHash(journal.latest.source):null,after:settingsHash(source)});
  if(deferred&&(!journal.latest||!equal(journal.latest.source,source)))deltas.push({kind:'profile',id:c.companyId,field:'deferred_logo_reference',before:current.logo_url,after:logo});
  return {deltas,writes,extra,projection,targetHash:settingsHash({current,journal:journal.head,authority:authority.company}),reviewer:'native-company-settings-profile-canonical-target-v1'};
 }
 projection=projectTaxSource(db,source,c.companyId,authority.users,authority.definitions);
 const targetRules=db.prepare('SELECT * FROM tax_rules WHERE company_id=? ORDER BY id').all(c.companyId),targetVersions=db.prepare('SELECT * FROM tax_settings_versions WHERE company_id=? ORDER BY id').all(c.companyId),head=db.prepare('SELECT * FROM tax_settings WHERE company_id=?').get(c.companyId)??null;
 const prior=journal.latest?.source as any;
 if(prior){
  if(prior.rules.some((r:any)=>!source.rules.some((n:any)=>n.id===r.id))||prior.versions.some((v:any)=>!source.versions.some((n:any)=>n.id===v.id)))throw settingsConflict();
  for(const old of prior.versions)if(!equal(old,source.versions.find((n:any)=>n.id===old.id)))throw settingsConflict();
  for(const old of prior.rules){const next=source.rules.find((n:any)=>n.id===old.id);if(old.approval_status==='approved'&&!equal(old,next))throw settingsConflict();}
  if(prior.head&&source.head&&source.head.revision<prior.head.revision)throw settingsConflict();
 }
 const sourceRuleIds=new Set(projection.rules.map((r:any)=>r.id)),sourceDates=new Set(projection.versions.map((r:any)=>r.effective_from));
 // Never delete or silently replace a nonempty target history or a default
 // version. The native first import creates no target tax defaults, so every
 // target version here must have an exact explicit source counterpart.
 if(targetRules.some(r=>!sourceRuleIds.has(r.id))||targetVersions.some(v=>!sourceDates.has(v.effective_from)))throw settingsConflict();
 for(const rule of projection.rules){
  const current=db.prepare('SELECT * FROM tax_rules WHERE id=?').get(rule.id);
  if(current){
   if(current.company_id!==c.companyId)throw settingsConflict();
   const differences=taxRuleFields.filter(k=>current[k]!==rule[k]);
   if(differences.length){
    const priorRule=prior?.rules.find((r:any)=>r.id===rule.id);
    if(differences.length!==1||differences[0]!=='approval_status'||current.approval_status!=='draft'||rule.approval_status!=='approved'||priorRule?.approval_status!=='draft')throw settingsConflict();
    writes.push({type:'approve',row:rule});deltas.push({kind:'tax_rule',id:rule.id,field:'approval_status',before:'draft',after:'approved'});
   }
  }else{
   if(db.prepare('SELECT 1 FROM tax_rules WHERE company_id=? AND code=? AND effective_from=?').get(c.companyId,rule.code,rule.effective_from))throw settingsConflict();
   writes.push({type:'rule',row:rule});deltas.push({kind:'tax_rule',id:rule.id,field:'original_rule',before:null,after:rule});
  }
 }
 for(const version of projection.versions){
  const current=db.prepare('SELECT * FROM tax_settings_versions WHERE id=? OR (company_id=? AND effective_from=?)').all(version.id,c.companyId,version.effective_from);
  if(current.length){if(current.length!==1||current[0].id!==version.id||current[0].company_id!==c.companyId||taxVersionFields.some(k=>current[0][k]!==version[k]))throw settingsConflict();}
  else{writes.push({type:'version',row:version});deltas.push({kind:'tax_version',id:version.id,field:'original_version',before:null,after:version});}
 }
 if(projection.head){
  if(head&&Number(head.revision)>projection.head.revision)throw settingsConflict();
  const expected=head?Object.fromEntries(taxVersionFields.map(k=>[k,head[k]])):null;
  const next=Object.fromEntries(taxVersionFields.map(k=>[k,projection.head[k]]));
  if(!equal(expected,next)){
   if(head&&!journal.latest&&!(head.enabled===0&&head.revision===1&&head.effective_from===null&&targetRules.length===0&&targetVersions.length===0))throw settingsConflict();
   writes.push({type:'head',row:projection.head});deltas.push({kind:'tax_head',id:c.companyId,field:'original_head',before:expected,after:next});
  }
 }else if(head&&(head.enabled!==0||head.effective_from!==null||head.revision!==1))throw settingsConflict();
 else if(!head){writes.push({type:'empty_head'});deltas.push({kind:'tax_head',id:c.companyId,field:'explicit_unconfigured_state',before:null,after:'disabled_without_dates_or_approval'});}
 if(!journal.latest||!equal(journal.latest.source,source))deltas.push({kind:'tax',id:c.companyId,field:'source_attestation',before:journal.latest?settingsHash(journal.latest.source):null,after:settingsHash(source)});
 return {deltas,writes,extra:{source_tax_configured:!!projection.head,source_rules:projection.rules.length,source_versions:projection.versions.length},projection,targetHash:settingsHash({head,targetRules,targetVersions,journal:journal.head,definitions:settingsHash(authority.definitions)}),reviewer:'native-company-settings-tax-canonical-history-v1'};
}
export function applyCompanySettings(db:DatabaseSync,c:SettingsContext,state:ReturnType<typeof companySettingsState>,operation:string){
 if(c.kind==='profile'){
  if(state.writes.length)db.prepare('UPDATE companies SET '+state.writes.map(w=>w.field+'=?').join(',')+' WHERE id=?').run(...state.writes.map(w=>w.value),c.companyId);
  return;
 }
 for(const w of state.writes){const row=w.row;
  if(w.type==='empty_head'){db.prepare('INSERT INTO tax_settings(company_id) VALUES(?)').run(c.companyId);continue;}
  if(w.type==='approve'){if(db.prepare("UPDATE tax_rules SET approval_status='approved' WHERE id=? AND company_id=? AND approval_status='draft'").run(row.id,c.companyId).changes!==1)throw settingsConflict();}
  if(w.type==='rule'||w.type==='version'){
   const columns=w.type==='rule'?[...taxRuleFields,'created_at']:['id','company_id',...taxVersionFields,'updated_at'];
   db.prepare(`INSERT INTO ${w.type==='rule'?'tax_rules':'tax_settings_versions'}(${columns.join(',')}) VALUES(${columns.map(()=>'?').join(',')})`).run(...columns.map(k=>row[k]));
  }
  if(w.type==='head'){
   const columns=['company_id',...taxVersionFields,'updated_at'];
   db.prepare(`INSERT INTO tax_settings(${columns.join(',')}) VALUES(${columns.map(()=>'?').join(',')}) ON CONFLICT(company_id) DO UPDATE SET ${columns.filter(k=>k!=='company_id').map(k=>`${k}=excluded.${k}`).join(',')}`).run(...columns.map(k=>row[k]));
  }
 }
 db.prepare('INSERT INTO tax_settings_audit(id,company_id,actor_user_id,action,before_json,after_json,effective_from) VALUES(?,?,?,\'tax.native_source.reconciled\',?,?,?)').run(operation,c.companyId,c.ownerId,JSON.stringify({target_hash:state.targetHash}),JSON.stringify(state.projection.source),state.projection.head?.effective_from??null);
}
