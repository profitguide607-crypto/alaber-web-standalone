import { overlayCompanyProfile } from '../accounting/native-company-profile-projection';
import { definitionJournalState } from './native-definition-reconcile-journal';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { BadRequestException } from '@nestjs/common';
import { nativeIdentityReconcileState } from './native-identity-reconcile-state';
import { validateNativeDefinitions } from './native-definition-manifest';
import { definitionConflict } from './native-definition-reconcile-mapping';
export type DefinitionReconcileCommand={protocol:string;workspaceId:string;ownerId:string;identity:unknown;identityRequestHash:string;transferId:string;manifestHash:string;totalChunks:number;confirmed?:true;chunkIndex?:number;chunkHash?:string;chunkBase64?:string;challenge?:string;preview?:Record<string,unknown>};
const hash=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex');
const bad=()=>new BadRequestException('native_definition_reconcile_command_invalid');
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export function parseDefinitionReconcile(body:unknown,workspace:string){
 if(!body||typeof body!=='object'||Array.isArray(body))throw bad();const c=body as DefinitionReconcileCommand;
 const phase=c.protocol?.replace('native-definition-reconcile-','').replace('-v1','');
 const keys=['protocol','workspaceId','ownerId','identity','identityRequestHash','transferId','manifestHash','totalChunks',...(phase==='chunk'?['chunkIndex','chunkHash','chunkBase64']:phase==='preview'?['challenge']:phase==='review'?['challenge','preview','chunkIndex']:phase==='commit'?['challenge','preview','confirmed']:[])];
 if(!['status','chunk','preview','review','commit'].includes(phase)||c.protocol!==`native-definition-reconcile-${phase}-v1`||Object.keys(c).sort().join(',')!==keys.sort().join(',')||
  c.workspaceId!==workspace||typeof c.ownerId!=='string'||!/^[A-Za-z0-9._:-]{1,160}$/.test(c.ownerId)||!hex(c.identityRequestHash)||!hex(c.manifestHash)||
  c.transferId!=='native-definition-reconcile-'+c.manifestHash||!Number.isSafeInteger(c.totalChunks)||c.totalChunks<1||c.totalChunks>1024||
  (['preview','review','commit'].includes(phase)&&!hex(c.challenge))||(phase==='commit'&&c.confirmed!==true))throw bad();
 return {c,phase};
}
export function verifyDefinitionOwner(db:DatabaseSync,c:DefinitionReconcileCommand,all=false){
 const ids=all?(JSON.parse((c.identity as {manifestJson:string}).manifestJson).users as Array<{id:string}>).map(u=>u.id).sort():[c.ownerId];
 const state=nativeIdentityReconcileState(db,{...c,targets:ids,challenge:c.challenge??''});
 if(state.changedUsers)throw definitionConflict();
}
export function currentNativeDefinitionManifest(db:DatabaseSync,workspace:string){
 const latest=definitionJournalState(db,workspace);if(latest.manifest)return overlayCompanyProfile(db,workspace,latest.manifest);
 const row=db.prepare('SELECT transfer_id,manifest_hash FROM native_definition_imports WHERE workspace_id=?').get(workspace);if(!row)throw definitionConflict();
 const chunks=db.prepare('SELECT chunk_index,chunk_hash,chunk_base64 FROM native_definition_chunks WHERE workspace_id=? AND transfer_id=? ORDER BY chunk_index').all(workspace,row.transfer_id as string);
 const parts=chunks.map((chunk,index)=>{const b=Buffer.from(chunk.chunk_base64 as string,'base64');if(chunk.chunk_index!==index||hash(b)!==chunk.chunk_hash)throw definitionConflict();return b;});
 const bytes=Buffer.concat(parts);if(hash(bytes)!==row.manifest_hash)throw definitionConflict();return overlayCompanyProfile(db,workspace,JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)));
}
export function definitionStageRows(db:DatabaseSync,c:DefinitionReconcileCommand){
 const rows=db.prepare('SELECT * FROM native_definition_chunks WHERE workspace_id=? AND transfer_id=? ORDER BY chunk_index').all(c.workspaceId,c.transferId);
 if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='native_definition_reconcile_chunks'").get()){
  const legacy=db.prepare('SELECT * FROM native_definition_reconcile_chunks WHERE workspace_id=? AND transfer_id=? ORDER BY chunk_index').all(c.workspaceId,c.transferId);
  for(const row of legacy){const existing=rows.find(r=>r.chunk_index===row.chunk_index);if(existing){if(['owner_user_id','identity_request_hash','manifest_hash','total_chunks','chunk_hash','chunk_base64'].some(k=>existing[k]!==row[k]))throw definitionConflict();}else rows.push(row);}
  rows.sort((a,b)=>(a.chunk_index as number)-(b.chunk_index as number));
 }
 if(rows.some(r=>r.owner_user_id!==c.ownerId||r.identity_request_hash!==c.identityRequestHash||r.manifest_hash!==c.manifestHash||r.total_chunks!==c.totalChunks))throw definitionConflict();return rows;
}
export function stageNativeDefinitionReconcile(db:DatabaseSync,c:DefinitionReconcileCommand,phase:string){
 verifyDefinitionOwner(db,c);currentNativeDefinitionManifest(db,c.workspaceId);
 let rows=definitionStageRows(db,c);
 if(phase==='status')return {protocol:c.protocol,workspace_id:c.workspaceId,owner_user_id:c.ownerId,transfer_id:c.transferId,manifest_hash:c.manifestHash,total_chunks:c.totalChunks,received_indices:rows.map(r=>r.chunk_index),authority_activated:false};
 if(!Number.isSafeInteger(c.chunkIndex)||c.chunkIndex!<0||c.chunkIndex!>=c.totalChunks||!hex(c.chunkHash)||typeof c.chunkBase64!=='string'||c.chunkBase64.length>87400||!/^[A-Za-z0-9+/]+={0,2}$/.test(c.chunkBase64))throw bad();
 const bytes=Buffer.from(c.chunkBase64,'base64');if(!bytes.length||bytes.length>65536||bytes.toString('base64')!==c.chunkBase64||hash(bytes)!==c.chunkHash)throw bad();
 const old=rows.find(r=>r.chunk_index===c.chunkIndex);if(old&&(old.chunk_hash!==c.chunkHash||old.chunk_base64!==c.chunkBase64))throw definitionConflict();
 if(!old)db.prepare('INSERT INTO native_definition_chunks(workspace_id,transfer_id,owner_user_id,identity_request_hash,manifest_hash,chunk_index,total_chunks,chunk_hash,chunk_base64) VALUES(?,?,?,?,?,?,?,?,?)')
  .run(c.workspaceId,c.transferId,c.ownerId,c.identityRequestHash,c.manifestHash,c.chunkIndex!,c.totalChunks,c.chunkHash,c.chunkBase64);
 rows=definitionStageRows(db,c);if(rows.length>c.totalChunks)throw definitionConflict();
 return {protocol:c.protocol,workspace_id:c.workspaceId,owner_user_id:c.ownerId,transfer_id:c.transferId,manifest_hash:c.manifestHash,chunk_index:c.chunkIndex,chunk_hash:c.chunkHash,staged:true,canonical_committed:false,authority_activated:false};
}
export function stagedNativeDefinitionManifest(db:DatabaseSync,c:DefinitionReconcileCommand){
 const rows=definitionStageRows(db,c);if(rows.length!==c.totalChunks)throw definitionConflict();
 const bytes=Buffer.concat(rows.map((r,i)=>{const b=Buffer.from(r.chunk_base64 as string,'base64');if(r.chunk_index!==i||hash(b)!==r.chunk_hash)throw definitionConflict();return b;}));
 if(bytes.length>64*1024*1024||hash(bytes)!==c.manifestHash)throw definitionConflict();
 const json=new TextDecoder('utf-8',{fatal:true}).decode(bytes),value=JSON.parse(json);
 const result=validateNativeDefinitions(value,c.workspaceId,c.ownerId,c.identityRequestHash);return {...result,json};
}
