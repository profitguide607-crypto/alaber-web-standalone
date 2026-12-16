import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { ConflictException, BadRequestException } from '@nestjs/common';
import { nativeIdentityReconcileState } from '../auth/native-identity-reconcile-state';
import { currentNativeDefinitionManifest } from '../auth/native-definition-reconcile-storage';
import { nativePlanHash } from '../auth/native-permission-plan';
export const keyConflict=()=>new ConflictException('native_account_keys_fresh_review_required');
// Contracts already present in migrations 009/023/044 and current consumers.
// No inference from local role labels, account codes or translated names.
export const accountKeyContracts:Record<string,readonly [string,string,number]>={
 assets:['asset','debit',0],receivables:['asset','debit',0],inventory:['asset','debit',0],
 liabilities:['liability','credit',0],equity:['equity','credit',0],revenue:['revenue','credit',0],expenses:['expense','debit',0],
 cash:['asset','debit',1],payables:['liability','credit',1],customer_credits:['liability','credit',1],
 capital:['equity','credit',1],opening_balance:['equity','credit',1],sales:['revenue','credit',1],sales_returns:['revenue','debit',1],
 cogs:['expense','debit',1],inventory_adjustments:['expense','debit',1],inventory_transit:['asset','debit',1],customer_advances:['liability','credit',1],
 'tax:input':['asset','debit',1],'tax:output':['liability','credit',1],commissions_expense:['expense','debit',1],commissions_payable:['liability','credit',1],
};
export type AccountKeyBinding={companyId:string;accountId:string;key:string;expected:{code:string;nameAr:string;nameEn:string;type:string;normalBalance:string;posting:boolean;active:boolean;parentId:string|null;currencyMode:string;currencies:string[];sourceKey:string|null}};
export type AccountKeyCommand={protocol:string;workspaceId:string;ownerId:string;identity:unknown;identityRequestHash:string;bindings:AccountKeyBinding[];challenge:string;review1?:Record<string,unknown>;review2?:Record<string,unknown>;approval1?:Record<string,unknown>;approved?:true;chunkIndex?:number};
export const keyScope=(workspace:string)=>'native-account-keys-v1:'+workspace;
const hash=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex');
export function reviewKeySource(db:DatabaseSync,c:AccountKeyCommand){
 const users=JSON.parse((c.identity as {manifestJson:string}).manifestJson).users as Array<{id:string}>;
 const identity=nativeIdentityReconcileState(db,{...c,targets:users.map(u=>u.id).sort()});if(identity.changedUsers)throw keyConflict();
 const imported=db.prepare('SELECT owner_user_id,transfer_id,manifest_hash FROM native_definition_imports WHERE workspace_id=?').get(c.workspaceId);
 if(!imported||imported.owner_user_id!==c.ownerId)throw keyConflict();
 const chunks=db.prepare('SELECT chunk_index,chunk_hash,chunk_base64 FROM native_definition_chunks WHERE workspace_id=? AND transfer_id=? ORDER BY chunk_index').all(c.workspaceId,imported.transfer_id as string);
 const bytes=Buffer.concat(chunks.map((r,i)=>{const b=Buffer.from(r.chunk_base64 as string,'base64');if(r.chunk_index!==i||hash(b)!==r.chunk_hash)throw keyConflict();return b;}));
 if(hash(bytes)!==imported.manifest_hash)throw keyConflict();
 const first=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
 if(first.workspaceId!==c.workspaceId||first.ownerId!==c.ownerId)throw keyConflict();
 const original=currentNativeDefinitionManifest(db,c.workspaceId);
 if(original.workspaceId!==c.workspaceId||original.ownerId!==c.ownerId||!Array.isArray(original.accounts))throw keyConflict();
 const seenKeys=new Set<string>(),seenAccounts=new Set<string>(),provenKeys=new Map<string,string|null>();
 for(const b of c.bindings){
  const contract=accountKeyContracts[b.key],owned=original.accounts.find((a:Record<string,unknown>)=>a.id===b.accountId&&a.companyId===b.companyId);
  const selectionKey=b.companyId+'\0'+b.key;
  if(!contract||!owned||seenKeys.has(selectionKey)||seenAccounts.has(b.accountId))throw keyConflict();
  seenKeys.add(selectionKey);seenAccounts.add(b.accountId);
  const e=b.expected;
  if(e.type!==contract[0]||e.normalBalance!==contract[1]||Number(e.posting)!==contract[2]||!e.active||
     owned.type!==e.type||owned.normalBalance!==e.normalBalance||owned.posting!==e.posting||owned.parentId!==e.parentId||owned.currencyMode!==e.currencyMode||
     (owned.systemKey!==null&&owned.systemKey!==b.key)||(e.sourceKey!==null&&e.sourceKey!==b.key))throw keyConflict();
  // A client echo is never evidence that a manual key was previously approved.
  const proven=owned.systemKey===b.key?b.key:approvedAccountKey(db,c.workspaceId,b.companyId,b.accountId);
  if(e.sourceKey!==null&&proven!==b.key)throw keyConflict();
  provenKeys.set(b.accountId,proven);
 }
 const bindingHash=nativePlanHash(c.bindings);
 return {bindingHash,provenKeys,sourceHash:nativePlanHash({identity:c.identityRequestHash,original:imported.manifest_hash,current:nativePlanHash(original),bindings:c.bindings}),reviewer:'source-and-account-contract-v1'};
}
export function approvedAccountKey(db:DatabaseSync,workspace:string,company:string,account:string){
 const rows=db.prepare('SELECT idempotency_key,request_hash,response_json FROM idempotency_records WHERE scope=? ORDER BY rowid').all(keyScope(workspace));
 const imported=db.prepare('SELECT owner_user_id FROM native_definition_imports WHERE workspace_id=?').get(workspace);
 if(!imported)throw keyConflict();
 let result:string|null=null;
 for(const row of rows){
  if(typeof row.response_json!=='string')throw keyConflict();const r=JSON.parse(row.response_json);
  if(r.protocol!=='native-account-keys-approval2-v1'||r.workspace_id!==workspace||r.owner_user_id!==imported.owner_user_id||r.binding_hash!==r.operation_id||r.binding_hash!==row.request_hash||r.operation_id!==row.idempotency_key||r.keys_bound!==true||r.authority_activated!==false||r.grants_permissions!==false||r.business_data_imported!==false||r.provenance_contract!=='changed-rows-only-v1'||!Number.isSafeInteger(r.changed_count)||r.changed_count<1||!Array.isArray(r.bindings)||r.bindings.length!==r.changed_count)throw keyConflict();
  const audit=db.prepare("SELECT actor_user_id,metadata_json FROM audit_log WHERE id=? AND action='identity.native_account_keys_bound' AND entity_id=?").get(row.idempotency_key as string,workspace);
  if(!audit||audit.actor_user_id!==r.owner_user_id||audit.metadata_json!==row.response_json)throw keyConflict();
  for(const b of r.bindings)if(b.companyId===company&&b.accountId===account){if(result!==null&&result!==b.key)throw keyConflict();result=b.key;}
 }
 return result;
}
// A second mechanical check, not an independent human technical review.
// It verifies source provenance again instead of trusting a client echo.
export function reviewKeyTarget(db:DatabaseSync,c:AccountKeyCommand){
 const source=reviewKeySource(db,c);
 const rows=c.bindings.map(b=>{
  const row=db.prepare('SELECT * FROM accounts WHERE company_id=? AND id=?').get(b.companyId,b.accountId),e=b.expected;
  const company=db.prepare('SELECT id,is_active FROM companies WHERE id=?').get(b.companyId);
  const contract=accountKeyContracts[b.key];
  if(!row||!company||company.is_active!==1||!contract||row.account_type!==contract[0]||row.normal_balance!==contract[1]||row.is_posting!==contract[2]||row.is_active!==1||
    row.code!==e.code||row.name_ar!==e.nameAr||row.name_en!==e.nameEn||row.parent_account_id!==e.parentId||row.currency_mode!==e.currencyMode)throw keyConflict();
  if(db.prepare('SELECT 1 FROM accounts WHERE company_id=? AND system_key=? AND id<>?').get(b.companyId,b.key,b.accountId))throw keyConflict();
  if(row.system_key!==null&&(row.system_key!==b.key||source.provenKeys.get(b.accountId)!==b.key))throw keyConflict();
  const currencies=db.prepare('SELECT currency,is_active FROM account_currency_support WHERE company_id=? AND account_id=? ORDER BY currency').all(b.companyId,b.accountId);
  if(currencies.some(v=>v.is_active!==1)||nativePlanHash(currencies.map(v=>v.currency))!==nativePlanHash(e.currencies))throw keyConflict();
  return {binding:b,row,currencies,changed:row.system_key===null};
 });
 const generation={audit:db.prepare('SELECT coalesce(max(rowid),0) n FROM audit_log').get()!.n,writes:db.prepare('SELECT total_changes() n').get()!.n,dataVersion:db.prepare('PRAGMA data_version').get()!.data_version};
 return {rows,targetHash:nativePlanHash({generation,rows}),changed:rows.filter(r=>r.changed).length,reviewer:'canonical-target-and-unique-key-v1'};
}
export function parseAccountKeyCommand(body:unknown,workspace:string){
 const bad=()=>new BadRequestException('native_account_key_command_invalid');
 if(!body||typeof body!=='object'||Array.isArray(body))throw bad();const c=body as AccountKeyCommand;
 if(typeof c.protocol!=='string')throw bad();
 const phase=c.protocol.replace('native-account-keys-','').replace('-v1',''),extras=phase==='review1'?[]:phase==='review2'?['review1']:phase==='review-page'?['review1','review2','chunkIndex']:phase==='prepare'?['review1','review2']:phase==='approval1'?['review1','review2','approved']:phase==='approval2'?['review1','review2','approval1','approved']:[];
 const keys=['protocol','workspaceId','ownerId','identity','identityRequestHash','bindings','challenge',...extras].sort().join(',');
 const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9._:-]{1,220}$/.test(v);
 if(!['review1','review2','review-page','prepare','approval1','approval2'].includes(phase)||c.protocol!==`native-account-keys-${phase}-v1`||Object.keys(c).sort().join(',')!==keys||c.workspaceId!==workspace||!id(c.ownerId)||!/^[a-f0-9]{64}$/.test(c.identityRequestHash)||!/^[a-f0-9]{64}$/.test(c.challenge)||!Array.isArray(c.bindings)||!c.bindings.length||((phase==='approval1'||phase==='approval2')&&c.approved!==true))throw bad();
 if(phase==='review-page'&&(!Number.isSafeInteger(c.chunkIndex)||c.chunkIndex!<0))throw bad();
 let last='';
 for(const b of c.bindings){
  if(!b||Object.keys(b).sort().join(',')!=='accountId,companyId,expected,key'||!id(b.accountId)||!id(b.companyId)||!Object.hasOwn(accountKeyContracts,b.key)||!b.expected)throw bad();
  const e=b.expected;if(Object.keys(e).sort().join(',')!=='active,code,currencies,currencyMode,nameAr,nameEn,normalBalance,parentId,posting,sourceKey,type'||[e.code,e.nameAr,e.nameEn].some(v=>typeof v!=='string'||!v.length||v.length>240)||typeof e.posting!=='boolean'||typeof e.active!=='boolean'||(e.parentId!==null&&!id(e.parentId))||(e.sourceKey!==null&&typeof e.sourceKey!=='string')||!Array.isArray(e.currencies)||e.currencies.length===0||e.currencies.some(v=>typeof v!=='string'||!/^[A-Z]{3}$/.test(v))||new Set(e.currencies).size!==e.currencies.length||nativePlanHash(e.currencies)!==nativePlanHash([...e.currencies].sort()))throw bad();
  const sort=b.companyId+'\0'+b.key;if(sort<=last)throw bad();last=sort;
 }
 return {c,phase};
}
