import type { DatabaseSync } from 'node:sqlite';
import { acceptedCompanySettings,settingsConflict,settingsHash } from './native-company-settings-journal';
import { taxRuleFields,taxVersionFields,projectTaxSource } from './native-company-tax-source';
import { currentNativeDefinitionManifest } from '../auth/native-definition-reconcile-storage';
export function nativeTaxHistory(db:DatabaseSync,company:string){
 const entry=acceptedCompanySettings(db,company,'tax');if(!entry)return undefined;
 const original=db.prepare('SELECT source_scopes_json FROM native_identity_imports WHERE workspace_id=?').get(entry.workspace);
 if(!original)throw settingsConflict();const users=new Set<string>(JSON.parse(original.source_scopes_json as string).map((u:any)=>u.id));
 const projected=projectTaxSource(db,entry.source,company,users,currentNativeDefinitionManifest(db,entry.workspace));
 for(const expected of projected.versions){
  const actual=db.prepare('SELECT * FROM tax_settings_versions WHERE id=?').get(expected.id);
  if(!actual||actual.company_id!==company||taxVersionFields.some(k=>actual[k]!==expected[k]))throw settingsConflict();
 }
 for(const expected of projected.rules){
  const actual=db.prepare('SELECT * FROM tax_rules WHERE id=?').get(expected.id);
  if(!actual||actual.company_id!==company)throw settingsConflict();
  const changed=taxRuleFields.filter(k=>actual[k]!==expected[k]);
  if(changed.length){
   if(changed.length!==1||changed[0]!=='approval_status'||expected.approval_status!=='draft'||actual.approval_status!=='approved')throw settingsConflict();
   const audit=db.prepare("SELECT actor_user_id,metadata_json FROM audit_log WHERE action='tax.sales_rule.approved' AND entity_type='tax_rule' AND entity_id=? ORDER BY rowid DESC LIMIT 1").get(expected.id);
   const m=audit?JSON.parse(audit.metadata_json as string):null;
   if(!m||m.companyId!==company||typeof m.reason!=='string'||m.reason.trim().length<5||!m.before||taxRuleFields.some(k=>m.before[k]!==expected[k]))throw settingsConflict();
  }
 }
 const head=db.prepare('SELECT * FROM tax_settings WHERE company_id=?').get(company);if(!head)throw settingsConflict();
 if(projected.head){
  if(Number(head.revision)<projected.head.revision)throw settingsConflict();
  if(head.revision===projected.head.revision){if(taxVersionFields.some(k=>head[k]!==projected.head[k]))throw settingsConflict();}
  else{
   const audits=db.prepare('SELECT after_json FROM tax_settings_audit WHERE company_id=? ORDER BY rowid DESC').all(company);
   if(!audits.some(a=>{const after=JSON.parse(a.after_json as string);return taxVersionFields.every(k=>head[k]===after[k]);}))throw settingsConflict();
  }
 }else if(head.effective_from===null){if(head.enabled!==0||head.revision!==1)throw settingsConflict();}
 else{
  const audits=db.prepare("SELECT after_json FROM tax_settings_audit WHERE company_id=? AND action='tax.settings.updated' ORDER BY rowid DESC").all(company);
  if(!audits.some(a=>{const after=JSON.parse(a.after_json as string);return taxVersionFields.every(k=>head[k]===after[k]);}))throw settingsConflict();
 }
 return {entry,projected,head};
}
export function guardNativeTaxVersionEdit(db:DatabaseSync,company:string,date:string){
 const state=nativeTaxHistory(db,company);
 if(state?.projected.versions.some(v=>v.effective_from===date))throw settingsConflict();
 return !!state;
}
export function nativeTaxRuleEvidence(db:DatabaseSync,company:string,id:string){
 const entry=acceptedCompanySettings(db,company,'tax');if(!entry)return {};
 const original=entry.source.rules.find((r:any)=>r.id===id);if(!original)return {};
 return {native_source_approval_status:original.approval_status,...(original.approval_status==='approved'?{native_source_approved_by:original.approved_by,native_source_approval_reason:original.approval_reason}:{}),native_source_hash:settingsHash(entry.source)};
}
