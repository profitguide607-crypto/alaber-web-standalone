import type { DatabaseSync } from 'node:sqlite';
import { nativeAccountDefinitionKey } from '../accounting/native-account-key-definition';
import { nativePlanHash } from './native-permission-plan';
import { definitionKinds,DefinitionKind,DefinitionRow,definitionMapping,mappedDefinition,definitionCurrencies,definitionConflict } from './native-definition-reconcile-mapping';
import { currentNativeDefinitionManifest,DefinitionReconcileCommand,stagedNativeDefinitionManifest,verifyDefinitionOwner } from './native-definition-reconcile-storage';
const canonical=(v:unknown):unknown=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:1).map(([k,v])=>[k,canonical(v)])):v;
const equal=(a:unknown,b:unknown)=>nativePlanHash(canonical(a))===nativePlanHash(canonical(b));
function immutableSource(row:DefinitionRow,kind:DefinitionKind){
 const omit=new Set(['name_ar','name_en',...(kind==='accounts'?['currencies','supported_currencies','currency']:[]),...(kind==='warehouses'?['cost_center_id']:[])]);
 return Object.fromEntries(Object.entries(row.source as Record<string,unknown>).filter(([key])=>!omit.has(key)));
}
function immutableFields(row:DefinitionRow,kind:DefinitionKind){return Object.fromEntries(Object.entries(row).filter(([key])=>!['nameAr','nameEn','source',...(kind==='accounts'?['currencies']:[]),...(kind==='warehouses'?['costCenterId']:[])].includes(key)));}

/** Whole-manifest, explicitly reviewed metadata reconciliation. Existing
 * structure is fixed: no removal, currency withdrawal, reparent/retype, code,
 * system-key, activity/default/storefront or inventory-account changes.
 */
export function nativeDefinitionReconcileState(db:DatabaseSync,c:DefinitionReconcileCommand){
 verifyDefinitionOwner(db,c,true);
 const previous=currentNativeDefinitionManifest(db,c.workspaceId),staged=stagedNativeDefinitionManifest(db,c),next=staged.manifest;
 if(previous.workspaceId!==c.workspaceId||previous.ownerId!==c.ownerId||
  (previous.protocol==='native-definition-manifest-v2'&&next.protocol!=='native-definition-manifest-v2'))throw definitionConflict();
 const changes:Array<{kind:DefinitionKind;next:DefinitionRow;previous:DefinitionRow|null;row:unknown;currencies:string[];fields:Array<{field:string;before:unknown;after:unknown}>}>=[];
 for(const kind of definitionKinds){
  const before=(previous[kind]??[]) as DefinitionRow[],after=((next as unknown as Record<string,unknown>)[kind]??[]) as DefinitionRow[];
  if(kind==='companies'&&!equal(before.map(r=>r.id).sort(),after.map(r=>r.id).sort()))throw definitionConflict();
  const byId=new Map(after.map(r=>[r.id,r]));if(before.some(r=>!byId.has(r.id)))throw definitionConflict();
  const oldById=new Map(before.map(r=>[r.id,r]));
  // New graph rows are inserted parent-first using the unchanged validator.
  const ordered=kind==='accounts'?staged.orderedAccounts:kind==='costCenters'?staged.orderedCostCenters:after;
  for(const candidate of ordered){
   const n=candidate as unknown as DefinitionRow,p=oldById.get(n.id)??null,mapped=mappedDefinition(kind,n);
   const row=db.prepare(`SELECT * FROM ${definitionMapping[kind].table} WHERE id=?`).get(n.id as string)??null;
   const current=kind==='accounts'?definitionCurrencies(db,n.id as string):[];
   if(p){
    if(!row||!equal(immutableFields(p,kind),immutableFields(n,kind))||!equal(immutableSource(p,kind),immutableSource(n,kind)))throw definitionConflict();
    const old=mappedDefinition(kind,p);
    if(kind==='accounts')old.system_key=nativeAccountDefinitionKey(db,c.workspaceId,{id:p.id as string,companyId:p.companyId as string,systemKey:p.systemKey as string|null});
    if(Object.entries(old).some(([key,value])=>row[key]!==value))throw definitionConflict();
    if(kind==='warehouses'&&p.costCenterId!==n.costCenterId&&(p.costCenterId!==null||n.costCenterId===null))throw definitionConflict();
    if(kind==='accounts'&&(!equal(current.map(r=>r.currency),[...(p.currencies as string[])].sort())||current.some(r=>r.company_id!==p.companyId||r.is_active!==1)||(p.currencies as string[]).some(v=>!(n.currencies as string[]).includes(v))))throw definitionConflict();
   }else{
    if(kind==='companies'||row||current.length||!previous.companies.some((co:DefinitionRow)=>co.id===n.companyId))throw definitionConflict();
    if(kind==='warehouses'&&n.isDefault===true&&db.prepare('SELECT 1 FROM warehouses WHERE company_id=? AND is_default=1').get(n.companyId as string))throw definitionConflict();
   }
   if(kind==='accounts'&&n.currencyMode==='single'&&(n.currencies as string[]).length>1)throw definitionConflict();
   const fields:Array<{field:string;before:unknown;after:unknown}>=[];
   if(!p)for(const [field,value]of Object.entries(n))if(field!=='source'&&field!=='id'&&field!=='companyId')fields.push({field,before:null,after:value});
   if(p){
    for(const field of ['nameAr','nameEn',...(kind==='warehouses'?['costCenterId']:[])])if(!equal(p[field],n[field]))fields.push({field,before:p[field],after:n[field]});
    if(kind==='accounts'&&!equal([...(p.currencies as string[])].sort(),[...(n.currencies as string[])].sort()))fields.push({field:'currencies',before:[...(p.currencies as string[])].sort(),after:[...(n.currencies as string[])].sort()});
   }
   const currencies=kind==='accounts'?(n.currencies as string[]).filter(currency=>!current.some(r=>r.currency===currency)):[];
   if(!p||fields.length)changes.push({kind,next:n,previous:p,row,currencies,fields});
  }
 }
 const generation={audit:db.prepare('SELECT coalesce(max(rowid),0) n FROM audit_log').get()!.n,writes:db.prepare('SELECT total_changes() n').get()!.n,dataVersion:db.prepare('PRAGMA data_version').get()!.data_version};
 return {changes,sourceJson:staged.json,targetHash:nativePlanHash({generation,previous,changes}),deltas:changes.map(c=>({kind:c.kind,id:c.next.id,company_id:c.next.companyId??c.next.id,name_ar:c.next.nameAr,name_en:c.next.nameEn,action:c.previous?'update':'insert',fields:c.fields})),changedRecords:changes.length};
}
