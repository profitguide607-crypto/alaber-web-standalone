import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { definitionConflict } from './native-definition-reconcile-mapping';
import { validateNativeDefinitions } from './native-definition-manifest';

// Existing <=082 storage only. Never updates import chunks, historical 083
// rows, accounts or prior receipts. Every journal append requires its matching
// audit in the caller's same SQLite transaction. Not a new wire protocol.
const scope=(workspace:string)=>'native-definition-reconcile-journal-v1:'+workspace;
const markerPrefix='native-definition-reconcile-receipt-';
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
type Receipt=Record<string,unknown>;
type Entry={operationId:string;workspace:string;owner:string;manifestHash:string;targetHash:string;commandHash:string;sourceJson:string;receipt:Receipt;previousHash:string};
const summary=(e:Entry)=>({operationId:e.operationId,workspace:e.workspace,owner:e.owner,manifestHash:e.manifestHash,targetHash:e.targetHash,commandHash:e.commandHash,receipt:e.receipt,previousHash:e.previousHash});
type Summary=ReturnType<typeof summary>;
export type DefinitionJournalState={manifest:Record<string,any>|null;head:string;entries:Summary[];legacy:Summary[]};
function validateEntry(db:DatabaseSync,e:Entry,workspace:string){
 if(e.workspace!==workspace||typeof e.sourceJson!=='string'||Buffer.byteLength(e.sourceJson)>64*1024*1024||
  typeof e.commandHash!=='string'||!/^[a-f0-9]{64}$/.test(e.commandHash)||
  e.operationId!=='native-definition-reconcile-'+e.commandHash||digest(e.sourceJson)!==e.manifestHash)throw definitionConflict();
 const r=e.receipt,source=JSON.parse(e.sourceJson);
 if(r.protocol!=='native-definition-reconcile-commit-v1'||r.workspace_id!==workspace||r.owner_user_id!==e.owner||
  r.operation_id!==e.operationId||r.command_hash!==e.commandHash||r.manifest_hash!==e.manifestHash||r.target_hash!==e.targetHash||
  r.definitions_reconciled!==true||r.grants_permissions!==false||r.business_data_imported!==false||r.authority_activated!==false||
  typeof r.identity_request_hash!=='string')throw definitionConflict();
 validateNativeDefinitions(source,workspace,e.owner,r.identity_request_hash);
 const audit=db.prepare("SELECT actor_user_id,entity_type,entity_id,metadata_json FROM audit_log WHERE id=? AND action='identity.native_definition_reconciliation'").get(e.operationId);
 if(!audit||audit.actor_user_id!==e.owner||audit.entity_type!=='workspace'||audit.entity_id!==workspace||audit.metadata_json!==JSON.stringify(r))throw definitionConflict();
 return source;
}
function readJournal(db:DatabaseSync,workspace:string,pendingAudit?:string):DefinitionJournalState{
 const entries:Summary[]=[],legacy:Summary[]=[];let manifest:Record<string,any>|null=null,head='';
 // Read compatibility only when an owner already has historical 083 storage.
 // This code never creates those tables or runs that unapproved migration.
 if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='native_definition_reconciliations'").get()){
  const rows=db.prepare('SELECT * FROM native_definition_reconciliations WHERE workspace_id=? ORDER BY rowid').iterate(workspace);
  for(const row of rows){const e={operationId:row.operation_id,workspace:row.workspace_id,owner:row.owner_user_id,manifestHash:row.manifest_hash,targetHash:row.target_hash,commandHash:row.command_hash,sourceJson:row.source_manifest_json,receipt:JSON.parse(row.receipt_json as string),previousHash:head} as Entry;
   manifest=validateEntry(db,e,workspace);legacy.push(summary(e));head=digest(JSON.stringify(e));}
 }
 const markers=db.prepare('SELECT * FROM native_definition_chunks WHERE workspace_id=? AND transfer_id LIKE ? ORDER BY rowid').all(workspace,markerPrefix+'%');
 const records=db.prepare('SELECT idempotency_key,request_hash,response_json FROM idempotency_records WHERE scope=? ORDER BY rowid').iterate(scope(workspace));
 for(const row of records){
  if(typeof row.response_json!=='string')throw definitionConflict();
  const e=JSON.parse(row.response_json) as Entry;
  if(!e||Object.keys(e).sort().join(',')!==['operationId','workspace','owner','manifestHash','targetHash','commandHash','sourceJson','receipt','previousHash'].sort().join(',')||
   e.operationId!==row.idempotency_key||e.commandHash!==row.request_hash||e.previousHash!==head||entries.some(p=>p.operationId===e.operationId)||legacy.some(p=>p.operationId===e.operationId))throw definitionConflict();
  const marker=markers.find(m=>m.transfer_id===markerPrefix+e.commandHash);
  if(!marker||marker.owner_user_id!==e.owner||marker.identity_request_hash!==e.receipt.identity_request_hash||marker.manifest_hash!==e.manifestHash||marker.chunk_index!==0||marker.total_chunks!==1)throw definitionConflict();
  const markerBytes=Buffer.from(marker.chunk_base64 as string,'base64');
  if(markerBytes.toString('base64')!==marker.chunk_base64||digest(markerBytes.toString('utf8'))!==marker.chunk_hash)throw definitionConflict();
  const seal=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(markerBytes));
  if(seal.protocol!=='native-definition-journal-seal-v1'||seal.entry_hash!==digest(row.response_json)||seal.operation_id!==e.operationId||seal.previous_hash!==head)throw definitionConflict();
  manifest=validateEntry(db,e,workspace);entries.push(summary(e));head=digest(row.response_json);
 }
 if(markers.length!==entries.length)throw definitionConflict();
 const known=new Set([...legacy,...entries].map(e=>e.operationId));
 const audits=db.prepare("SELECT id FROM audit_log WHERE action='identity.native_definition_reconciliation' AND entity_type='workspace' AND entity_id=? ORDER BY rowid").all(workspace);
 if(audits.some(a=>!known.has(a.id as string)&&a.id!==pendingAudit))throw definitionConflict();
 return {manifest,head,entries,legacy};
}
export const definitionJournalState=(db:DatabaseSync,workspace:string)=>readJournal(db,workspace);
export function definitionJournalReceipt(db:DatabaseSync,workspace:string,operationId:string,commandHash:string){
 const s=definitionJournalState(db,workspace),e=[...s.legacy,...s.entries].find(r=>r.operationId===operationId);
 if(e&&e.commandHash!==commandHash)throw definitionConflict();return e?.receipt;
}
export function appendDefinitionJournal(db:DatabaseSync,e:Omit<Entry,'previousHash'>){
 const state=readJournal(db,e.workspace,e.operationId),entry={...e,previousHash:state.head};
 if([...state.legacy,...state.entries].some(r=>r.operationId===entry.operationId))throw definitionConflict();
 // Validate source and exact persisted audit, then append. The caller commits
 // only after validating the resulting journal and FK check; failure rolls back.
 validateEntry(db,entry,e.workspace);
 db.prepare('INSERT INTO idempotency_records(scope,idempotency_key,request_hash,response_json) VALUES(?,?,?,?)')
  .run(scope(e.workspace),e.operationId,e.commandHash,JSON.stringify(entry));
 // A seal in the pre-existing 079 immutable chunk store makes generic receipt
 // or audit rewrites/deletions detectable even if both mutable rows are changed.
 const marker=JSON.stringify({protocol:'native-definition-journal-seal-v1',operation_id:e.operationId,previous_hash:state.head,entry_hash:digest(JSON.stringify(entry))});
 db.prepare('INSERT INTO native_definition_chunks(workspace_id,transfer_id,owner_user_id,identity_request_hash,manifest_hash,chunk_index,total_chunks,chunk_hash,chunk_base64) VALUES(?,?,?,?,?,0,1,?,?)')
  .run(e.workspace,markerPrefix+e.commandHash,e.owner,e.receipt.identity_request_hash as string,e.manifestHash,digest(marker),Buffer.from(marker).toString('base64'));
 definitionJournalState(db,e.workspace);
}
