import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
export const settingsConflict=()=>new ConflictException('native_company_settings_fresh_review_required');
export const settingsHash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
export type SettingsKind='profile'|'tax';
type Entry={workspace:string;company:string;kind:SettingsKind;owner:string;source:Record<string,any>;sourceJson:string;receipt:Record<string,any>;previousHash:string};
const scope=(w:string,c:string,k:string)=>`native-company-settings-v1:${w}:${c}:${k}`;
const prefix='native-company-settings-seal-';
export function settingsHistory(db:DatabaseSync,workspace:string,company:string,kind:SettingsKind,pending?:string){
 let head='',latest:Entry|undefined;const hashes=new Map<string,string>();const entries:Omit<Entry,'source'|'sourceJson'>[]=[],known=new Set<string>();
 const markers=db.prepare('SELECT * FROM native_definition_chunks WHERE workspace_id=? AND transfer_id LIKE ? ORDER BY rowid').all(workspace,prefix+'%');
 const matched=new Set<string>();
 for(const row of db.prepare('SELECT idempotency_key,request_hash,response_json FROM idempotency_records WHERE scope=? ORDER BY rowid').iterate(scope(workspace,company,kind))){
  if(typeof row.response_json!=='string')throw settingsConflict();const e=JSON.parse(row.response_json) as Entry,r=e.receipt,operation=r?.operation_id;
  if(!e||Object.keys(e).sort().join(',')!==['workspace','company','kind','owner','source','sourceJson','receipt','previousHash'].sort().join(',')||e.workspace!==workspace||e.company!==company||e.kind!==kind||e.previousHash!==head||typeof operation!=='string'||known.has(operation)||operation!==row.idempotency_key||operation!=='native-company-settings-'+row.request_hash||r.command_hash!==row.request_hash||r.protocol!=='native-company-settings-commit-v1'||r.workspace_id!==workspace||r.company_id!==company||r.kind!==kind||r.owner_user_id!==e.owner||typeof e.sourceJson!=='string'||Buffer.byteLength(e.sourceJson)>64*1024*1024||r.source_hash!==createHash('sha256').update(e.sourceJson).digest('hex')||settingsHash(JSON.parse(e.sourceJson))!==settingsHash(e.source)||r.settings_reconciled!==true||r.authority_activated!==false||r.grants_permissions!==false||r.business_data_imported!==false)throw settingsConflict();
  const audit=db.prepare("SELECT actor_user_id,entity_type,entity_id,metadata_json FROM audit_log WHERE id=? AND action='identity.native_company_settings_reconciled'").get(operation);
  if(!audit||audit.actor_user_id!==e.owner||audit.entity_type!=='company_'+kind||audit.entity_id!==company||audit.metadata_json!==JSON.stringify(r))throw settingsConflict();
  const marker=markers.find(m=>m.transfer_id===prefix+row.request_hash);
  if(!marker||marker.owner_user_id!==e.owner||marker.identity_request_hash!==r.identity_request_hash||marker.manifest_hash!==r.source_hash||marker.chunk_index!==0||marker.total_chunks!==1)throw settingsConflict();
  const bytes=Buffer.from(marker.chunk_base64 as string,'base64');if(bytes.toString('base64')!==marker.chunk_base64||createHash('sha256').update(bytes).digest('hex')!==marker.chunk_hash)throw settingsConflict();
  const seal=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  if(seal.protocol!=='native-company-settings-seal-v1'||seal.company_id!==company||seal.kind!==kind||seal.operation_id!==operation||seal.previous_hash!==head||seal.entry_hash!==settingsHash(e))throw settingsConflict();
  matched.add(marker.transfer_id as string);known.add(operation);latest=e;head=settingsHash(e);hashes.set(operation,head);
  entries.push({workspace:e.workspace,company:e.company,kind:e.kind,owner:e.owner,receipt:e.receipt,previousHash:e.previousHash});
 }
 for(const m of markers){const seal=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(m.chunk_base64 as string,'base64')));if(seal.company_id===company&&seal.kind===kind&&!matched.has(m.transfer_id as string))throw settingsConflict();}
 const audits=db.prepare("SELECT id FROM audit_log WHERE action='identity.native_company_settings_reconciled' AND entity_type=? AND entity_id=?").all('company_'+kind,company);
 if(audits.some(a=>!known.has(a.id as string)&&a.id!==pending))throw settingsConflict();
 return {head,latest,entries,hashes};
}
export function appendSettingsHistory(db:DatabaseSync,e:Omit<Entry,'previousHash'>){
 const operation=e.receipt.operation_id,command=e.receipt.command_hash,previous=settingsHistory(db,e.workspace,e.company,e.kind,operation),entry={...e,previousHash:previous.head};
 db.prepare('INSERT INTO idempotency_records(scope,idempotency_key,request_hash,response_json) VALUES(?,?,?,?)').run(scope(e.workspace,e.company,e.kind),operation,command,JSON.stringify(entry));
 const seal=JSON.stringify({protocol:'native-company-settings-seal-v1',company_id:e.company,kind:e.kind,operation_id:operation,previous_hash:previous.head,entry_hash:settingsHash(entry)});
 db.prepare('INSERT INTO native_definition_chunks(workspace_id,transfer_id,owner_user_id,identity_request_hash,manifest_hash,chunk_index,total_chunks,chunk_hash,chunk_base64) VALUES(?,?,?,?,?,0,1,?,?)').run(e.workspace,prefix+command,e.owner,e.receipt.identity_request_hash,e.receipt.source_hash,createHash('sha256').update(seal).digest('hex'),Buffer.from(seal).toString('base64'));
 settingsHistory(db,e.workspace,e.company,e.kind);
}
export function acceptedCompanySettings(db:DatabaseSync,company:string,kind:SettingsKind){
 const workspaces=new Set<string>();
 for(const row of db.prepare('SELECT workspace_id,chunk_base64 FROM native_definition_chunks WHERE transfer_id LIKE ?').iterate(prefix+'%')){
  const seal=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(row.chunk_base64 as string,'base64')));if(seal.company_id===company&&seal.kind===kind)workspaces.add(row.workspace_id as string);
 }
 if(!workspaces.size)return undefined;if(workspaces.size!==1)throw settingsConflict();
 const state=settingsHistory(db,[...workspaces][0],company,kind);if(!state.latest)throw settingsConflict();return state.latest;
}
