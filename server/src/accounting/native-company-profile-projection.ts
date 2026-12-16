import type { DatabaseSync } from 'node:sqlite';
import { acceptedCompanySettings,settingsHistory,settingsConflict,settingsHash } from './native-company-settings-journal';
export const profileFields={name_ar:'nameAr',name_en:'nameEn',address_line:'addressLine',city:'city',country_code:'countryCode',logo_url:'logoUrl'} as const;
export function projectCompanyProfile(source:Record<string,any>,company:string){
 if(Object.keys(source).sort().join(',')!==['company','profile','protocol','companyId'].sort().join(',')||source.protocol!=='native-company-profile-source-v1'||source.companyId!==company||!source.company||typeof source.company!=='object'||Array.isArray(source.company)||(source.profile!==null&&(!source.profile||typeof source.profile!=='object'||Array.isArray(source.profile))))throw settingsConflict();
 const row=source.company,cache=source.profile;
 if(row.id!==company)throw settingsConflict();
 for(const r of [row,cache].filter(Boolean))for(const k of ['company_id','companyId','_company'])if(r[k]!==undefined&&r[k]!==company)throw settingsConflict();
 if(cache?.local_pending===true||(cache?.sync_status&&cache.sync_status!=='local_only'))throw settingsConflict();
 const projection:Record<string,string|null>={};
 for(const [snake,camel] of Object.entries(profileFields)){
  const values=[row[snake],row[camel],cache?.[snake],cache?.[camel]].filter(v=>v!==undefined);
  if(values.length&&values.some(v=>v!==values[0]))throw settingsConflict();
  if(!values.length&&!snake.startsWith('name_'))continue;
  const value=values[0]??null,max=snake.startsWith('name_')?160:snake==='address_line'?240:snake==='city'?100:snake==='country_code'?2:500;
  if(value!==null&&(typeof value!=='string'||value.trim()!==value||value.length>max||/[\u0000-\u001f\u007f]/.test(value)))throw settingsConflict();
  if(snake.startsWith('name_')&&(typeof value!=='string'||value.length<2))throw settingsConflict();
  if(snake==='country_code'&&value!==null&&!/^[A-Za-z]{2}$/.test(value))throw settingsConflict();
  // Logo references are retained verbatim as deferred item-3 media metadata,
  // never made public, fetched or written as a guessed server URL here.
  projection[snake]=snake==='country_code'&&typeof value==='string'?value.toUpperCase():value;
 }
 return projection;
}
/** A receipt-backed overlay explains explicitly accepted company source/name
 * divergence. Original manifests/chunks are never rewritten. A later canonical
 * definition receipt takes precedence; old profile receipts cannot undo it. */
export function overlayCompanyProfile(db:DatabaseSync,workspace:string,manifest:Record<string,any>){
 let result=manifest;
 for(const company of manifest.companies){
  const entry=acceptedCompanySettings(db,company.id,'profile');if(!entry||entry.workspace!==workspace)continue;
  const history=settingsHistory(db,workspace,company.id,'profile');let target={...company};
  for(const row of db.prepare('SELECT response_json FROM idempotency_records WHERE scope=? ORDER BY rowid').iterate('native-company-settings-v1:'+workspace+':'+company.id+':profile')){
   const accepted=JSON.parse(row.response_json as string);
   if(settingsHash(accepted)!==history.hashes.get(accepted.receipt.operation_id))throw settingsConflict();
   if(settingsHash(target)!==accepted.receipt.definition_company_before_hash)continue;
   const projection=projectCompanyProfile(accepted.source,company.id);
   target={...target,nameAr:projection.name_ar,nameEn:projection.name_en,source:accepted.source.company};
  }
  if(settingsHash(target)===settingsHash(company))continue;
  if(result===manifest)result={...manifest,companies:manifest.companies.map((c:any)=>({...c}))};
  Object.assign(result.companies.find((c:any)=>c.id===company.id),target);
 }
 return result;
}
