import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { validateNativeDefinitions } from './native-definition-manifest';

const hash=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex');
const conflict=()=>new ConflictException('native_definition_requires_reconciliation');
const bad=()=>new BadRequestException('native_definition_command_invalid');
type Command={protocol:string;workspaceId:string;ownerId:string;identityRequestHash:string;transferId:string;manifestHash:string;
 totalChunks:number;confirmed:true;chunkIndex?:number;chunkHash?:string;chunkBase64?:string};
function parse(body:unknown,workspace:string):Command {
 if(!body||typeof body!=='object'||Array.isArray(body))throw bad();const v=body as Command;
 if(!['native-definition-chunk-v1','native-definition-commit-v1','native-definition-status-v1'].includes(v.protocol)||v.confirmed!==true||v.workspaceId!==workspace||
  typeof v.ownerId!=='string'||!/^[A-Za-z0-9._:-]{1,160}$/.test(v.ownerId)||! /^[a-f0-9]{64}$/.test(v.identityRequestHash)||
  !/^[a-f0-9]{64}$/.test(v.manifestHash)||v.transferId!=='native-definitions-'+v.manifestHash||
  !Number.isSafeInteger(v.totalChunks)||v.totalChunks<1||v.totalChunks>1024)throw bad();
 const fields=['protocol','workspaceId','ownerId','identityRequestHash','transferId','manifestHash','totalChunks','confirmed'];
 if(v.protocol==='native-definition-chunk-v1')fields.push('chunkIndex','chunkHash','chunkBase64');
 if(Object.keys(v).sort().join(',')!==fields.sort().join(','))throw bad();return v;
}
function identity(db:DatabaseSync,c:Command) {
 const row=db.prepare('SELECT owner_user_id,request_hash FROM native_identity_imports WHERE workspace_id=?').get(c.workspaceId) as
  {owner_user_id:string;request_hash:string}|undefined;
 if(!row||row.owner_user_id!==c.ownerId||row.request_hash!==c.identityRequestHash||
   !db.prepare("SELECT 1 FROM users WHERE id=? AND status='active'").get(c.ownerId))throw conflict();
}
function receipt(db:DatabaseSync,c:Command):unknown|undefined {
 const row=db.prepare('SELECT transfer_id,manifest_hash,receipt_json FROM native_definition_imports WHERE workspace_id=? OR transfer_id=?')
  .get(c.workspaceId,c.transferId) as {transfer_id:string;manifest_hash:string;receipt_json:string}|undefined;
 if(!row)return undefined;if(row.transfer_id!==c.transferId||row.manifest_hash!==c.manifestHash)throw conflict();return JSON.parse(row.receipt_json);
}
function immutableInsert(db:DatabaseSync,table:string,id:string,columns:string[],values:(string|number|null)[]) {
 const current=db.prepare(`SELECT ${columns.join(',')} FROM ${table} WHERE id=?`).get(id);
 if(current){if(columns.some((column,index)=>current[column]!==values[index]))throw conflict();return;}
 db.prepare(`INSERT INTO ${table}(${columns.join(',')}) VALUES(${columns.map(()=>'?').join(',')})`).run(...values);
}

/** Same sealed native endpoint as identity. Bounded durable chunks survive a
 * lost acknowledgment/restart; canonical definitions appear ALL AT ONCE only
 * after complete digest/owner/identity/reference validation. No UPSERT/DELETE.
 */
export function importNativeDefinitions(db:DatabaseSync,body:unknown,workspace:string) {
 const c=parse(body,workspace);db.exec('BEGIN IMMEDIATE');
 try {
  identity(db,c);const previous=receipt(db,c);
  if(c.protocol==='native-definition-status-v1') {
   const rows=db.prepare('SELECT chunk_index,total_chunks,manifest_hash,identity_request_hash,owner_user_id FROM native_definition_chunks WHERE workspace_id=? AND transfer_id=? ORDER BY chunk_index').all(workspace,c.transferId);
   if(rows.some(p=>p.total_chunks!==c.totalChunks||p.manifest_hash!==c.manifestHash||p.identity_request_hash!==c.identityRequestHash||p.owner_user_id!==c.ownerId))throw conflict();
   const status={protocol:'native-definition-status-v1',workspace_id:workspace,owner_user_id:c.ownerId,transfer_id:c.transferId,
    manifest_hash:c.manifestHash,total_chunks:c.totalChunks,received_indices:rows.map(p=>p.chunk_index),definitions_imported:!!previous,authority_activated:false};
   db.exec('COMMIT');return status;
  }
  if(c.protocol==='native-definition-chunk-v1') {
   if(!Number.isSafeInteger(c.chunkIndex)||c.chunkIndex!<0||c.chunkIndex!>=c.totalChunks||
     typeof c.chunkBase64!=='string'||c.chunkBase64.length>87400||!/^[A-Za-z0-9+/]+={0,2}$/.test(c.chunkBase64)||
     typeof c.chunkHash!=='string'||!/^[a-f0-9]{64}$/.test(c.chunkHash))throw bad();
   const bytes=Buffer.from(c.chunkBase64,'base64');
   if(bytes.length===0||bytes.length>65536||bytes.toString('base64')!==c.chunkBase64||hash(bytes)!==c.chunkHash)throw bad();
   const existing=db.prepare('SELECT * FROM native_definition_chunks WHERE workspace_id=? AND transfer_id=? AND chunk_index=?')
    .get(workspace,c.transferId,c.chunkIndex!) as Record<string,unknown>|undefined;
   const same=existing&&existing.chunk_hash===c.chunkHash&&existing.chunk_base64===c.chunkBase64&&existing.total_chunks===c.totalChunks&&
    existing.identity_request_hash===c.identityRequestHash&&existing.owner_user_id===c.ownerId&&existing.manifest_hash===c.manifestHash;
   if(existing&&!same)throw conflict();
   const header=db.prepare('SELECT * FROM native_definition_chunks WHERE workspace_id=? AND transfer_id=? LIMIT 1').get(workspace,c.transferId);
   if(header&&(header.total_chunks!==c.totalChunks||header.manifest_hash!==c.manifestHash||header.identity_request_hash!==c.identityRequestHash||header.owner_user_id!==c.ownerId))throw conflict();
   if(!existing){
    if(previous)throw conflict();
    db.prepare(`INSERT INTO native_definition_chunks(workspace_id,transfer_id,owner_user_id,identity_request_hash,manifest_hash,chunk_index,total_chunks,chunk_hash,chunk_base64)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(workspace,c.transferId,c.ownerId,c.identityRequestHash,c.manifestHash,c.chunkIndex!,c.totalChunks,c.chunkHash,c.chunkBase64);
   }
   const ack={protocol:'native-definition-chunk-v1',workspace_id:workspace,owner_user_id:c.ownerId,transfer_id:c.transferId,
    manifest_hash:c.manifestHash,chunk_index:c.chunkIndex,chunk_hash:c.chunkHash,staged:true,canonical_committed:false,authority_activated:false};
   db.exec('COMMIT');return ack;
  }
  if(previous){db.exec('COMMIT');return previous;}
  const chunks=db.prepare('SELECT * FROM native_definition_chunks WHERE workspace_id=? AND transfer_id=? ORDER BY chunk_index').all(workspace,c.transferId);
  if(chunks.length!==c.totalChunks)throw conflict();
  const buffers:Buffer[]=[];
  for(let index=0;index<chunks.length;index++){
   const p=chunks[index];if(p.chunk_index!==index||p.total_chunks!==c.totalChunks||p.identity_request_hash!==c.identityRequestHash||p.manifest_hash!==c.manifestHash||p.owner_user_id!==c.ownerId)throw conflict();
   const b=Buffer.from(p.chunk_base64 as string,'base64');if(hash(b)!==p.chunk_hash)throw conflict();buffers.push(b);
  }
  const bytes=Buffer.concat(buffers);if(bytes.length>64*1024*1024||hash(bytes)!==c.manifestHash)throw conflict();
  let value:unknown;try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{throw bad();}
  const {manifest:m,orderedAccounts,orderedCostCenters}=validateNativeDefinitions(value,workspace,c.ownerId,c.identityRequestHash);
  for(const p of m.companies)immutableInsert(db,'companies',p.id,
   ['id','code','name_ar','name_en','functional_currency','is_active'],[p.id,p.code,p.nameAr,p.nameEn,p.functionalCurrency,Number(p.active)]);
  for(const a of orderedAccounts){
   immutableInsert(db,'accounts',a.id,['id','company_id','code','name_ar','name_en','account_type','normal_balance','parent_account_id','system_key','is_posting','is_active','currency_mode'],
    [a.id,a.companyId,a.code,a.nameAr,a.nameEn,a.type,a.normalBalance,a.parentId,a.systemKey,Number(a.posting),Number(a.active),a.currencyMode]);
   const existing=db.prepare('SELECT currency,is_active FROM account_currency_support WHERE account_id=? ORDER BY currency').all(a.id);
   if(existing.some(row=>!a.currencies.includes(row.currency as string)||row.is_active!==1))throw conflict();
   for(const currency of a.currencies)if(!existing.some(row=>row.currency===currency))db.prepare('INSERT INTO account_currency_support(account_id,company_id,currency) VALUES(?,?,?)').run(a.id,a.companyId,currency);
  }
  for(const c of orderedCostCenters)immutableInsert(db,'cost_centers',c.id,
   ['id','company_id','code','name_ar','name_en','center_type','parent_id','is_active','created_by'],
   [c.id,c.companyId,c.code,c.nameAr,c.nameEn,c.type,c.parentId,Number(c.active),c.createdBy]);
  for(const w of m.warehouses){
   if(w.costCenterId!==null&&!db.prepare("SELECT 1 FROM cost_centers WHERE id=? AND company_id=? AND center_type='branch' AND is_active=1").get(w.costCenterId,w.companyId))throw conflict();
   immutableInsert(db,'warehouses',w.id,['id','company_id','code','name_ar','name_en','inventory_account_id','is_default','storefront_enabled','is_active','cost_center_id'],
    [w.id,w.companyId,w.code,w.nameAr,w.nameEn,w.inventoryAccountId,Number(w.isDefault),Number(w.storefrontEnabled),Number(w.active),w.costCenterId]);
  }
  const result={protocol:'native-definition-commit-v1',workspace_id:workspace,owner_user_id:c.ownerId,transfer_id:c.transferId,manifest_hash:c.manifestHash,
   identity_request_hash:c.identityRequestHash,imported_companies:m.companies.length,imported_accounts:m.accounts.length,imported_warehouses:m.warehouses.length,
   ...(m.protocol==='native-definition-manifest-v2'?{imported_cost_centers:orderedCostCenters.length}:{}),
   imported_currency_support:m.accounts.reduce((n,a)=>n+a.currencies.length,0),definitions_imported:true,grants_permissions:false,business_data_imported:false,authority_activated:false};
  db.prepare('INSERT INTO native_definition_imports(workspace_id,owner_user_id,transfer_id,manifest_hash,receipt_json) VALUES(?,?,?,?,?)')
   .run(workspace,c.ownerId,c.transferId,c.manifestHash,JSON.stringify(result));
  db.prepare(`INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,'identity.native_definitions','workspace',?,?)`)
   .run(c.transferId,c.ownerId,workspace,JSON.stringify(result));
  if(db.prepare('PRAGMA foreign_key_check').get())throw conflict();db.exec('COMMIT');return result;
 }catch(error){db.exec('ROLLBACK');if(error instanceof BadRequestException||error instanceof ConflictException)throw error;throw conflict();}
}
