import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { settingsOwner,type SettingsContext } from './native-company-settings-state';
import { settingsConflict,type SettingsKind } from './native-company-settings-journal';
export type SettingsCommand=SettingsContext&{protocol:string;transferId:string;sourceHash:string;totalChunks:number;chunkIndex?:number;chunkHash?:string;chunkBase64?:string;review1?:Record<string,unknown>;review2?:Record<string,unknown>;preflight?:Record<string,unknown>;approved?:true};
export const bytesHash=(v:Buffer)=>createHash('sha256').update(v).digest('hex');
const hex=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export function parseSettingsCommand(body:unknown,workspace:string){
 if(!body||typeof body!=='object'||Array.isArray(body))throw settingsConflict();const c=body as SettingsCommand;
 const phase=typeof c.protocol==='string'?c.protocol.replace('native-company-settings-','').replace('-v1',''):'';
 const keys=['protocol','workspaceId','companyId','ownerId','identity','identityRequestHash','kind','transferId','sourceHash','totalChunks',...(['status','chunk'].includes(phase)?[]:['challenge']),...(phase==='chunk'?['chunkIndex','chunkHash','chunkBase64']:[]),...(['review2','review-page','prepare','commit'].includes(phase)?['review1']:[]),...(['review-page','prepare','commit'].includes(phase)?['review2']:[]),...(phase==='review-page'?['chunkIndex']:[]),...(phase==='commit'?['preflight','approved']:[])];
 if(!['status','chunk','review1','review2','review-page','prepare','commit'].includes(phase)||c.protocol!==`native-company-settings-${phase}-v1`||Object.keys(c).sort().join(',')!==keys.sort().join(',')||c.workspaceId!==workspace||!['profile','tax'].includes(c.kind)||![c.ownerId,c.companyId].every(v=>typeof v==='string'&&/^[A-Za-z0-9._:-]{1,160}$/.test(v))||!hex(c.identityRequestHash)||!hex(c.sourceHash)||c.transferId!==`native-company-settings-${c.kind}-${c.sourceHash}`||!Number.isSafeInteger(c.totalChunks)||c.totalChunks<1||c.totalChunks>1024||(!['status','chunk'].includes(phase)&&!hex(c.challenge))||(phase==='commit'&&c.approved!==true)||Buffer.byteLength(JSON.stringify(c))>1024*1024)throw settingsConflict();
 return {c,phase};
}
export function settingsChunks(db:DatabaseSync,c:SettingsCommand){
 const rows=db.prepare('SELECT * FROM native_definition_chunks WHERE workspace_id=? AND transfer_id=? ORDER BY chunk_index').all(c.workspaceId,c.transferId);
 if(rows.some(r=>r.owner_user_id!==c.ownerId||r.identity_request_hash!==c.identityRequestHash||r.manifest_hash!==c.sourceHash||r.total_chunks!==c.totalChunks))throw settingsConflict();return rows;
}
export function stageSettings(db:DatabaseSync,c:SettingsCommand,phase:string){
 settingsOwner(db,c);let rows=settingsChunks(db,c);
 if(phase==='status')return {protocol:c.protocol,workspace_id:c.workspaceId,company_id:c.companyId,kind:c.kind,source_hash:c.sourceHash,transfer_id:c.transferId,received_indices:rows.map(r=>r.chunk_index),canonical_committed:false,authority_activated:false};
 if(!Number.isSafeInteger(c.chunkIndex)||c.chunkIndex!<0||c.chunkIndex!>=c.totalChunks||!hex(c.chunkHash)||typeof c.chunkBase64!=='string'||c.chunkBase64.length>87384)throw settingsConflict();
 const bytes=Buffer.from(c.chunkBase64,'base64');if(bytes.length<1||bytes.length>65536||bytes.toString('base64')!==c.chunkBase64||bytesHash(bytes)!==c.chunkHash||(c.chunkIndex!==c.totalChunks-1&&bytes.length!==65536))throw settingsConflict();
 const old=rows.find(r=>r.chunk_index===c.chunkIndex);if(old&&(old.chunk_hash!==c.chunkHash||old.chunk_base64!==c.chunkBase64))throw settingsConflict();
 if(!old)db.prepare('INSERT INTO native_definition_chunks(workspace_id,transfer_id,owner_user_id,identity_request_hash,manifest_hash,chunk_index,total_chunks,chunk_hash,chunk_base64) VALUES(?,?,?,?,?,?,?,?,?)').run(c.workspaceId,c.transferId,c.ownerId,c.identityRequestHash,c.sourceHash,c.chunkIndex!,c.totalChunks,c.chunkHash,c.chunkBase64);
 return {protocol:c.protocol,workspace_id:c.workspaceId,company_id:c.companyId,kind:c.kind,source_hash:c.sourceHash,chunk_index:c.chunkIndex,chunk_hash:c.chunkHash,staged:true,canonical_committed:false,authority_activated:false};
}
export function settingsSource(db:DatabaseSync,c:SettingsCommand){
 const rows=settingsChunks(db,c);if(rows.length!==c.totalChunks)throw settingsConflict();
 const bytes=Buffer.concat(rows.map((r,i)=>{const part=Buffer.from(r.chunk_base64 as string,'base64');if(r.chunk_index!==i||part.toString('base64')!==r.chunk_base64||bytesHash(part)!==r.chunk_hash||part.length<1||part.length>65536||(i!==rows.length-1&&part.length!==65536))throw settingsConflict();return part;}));
 if(bytes.length>64*1024*1024||Math.ceil(bytes.length/65536)!==c.totalChunks||bytesHash(bytes)!==c.sourceHash)throw settingsConflict();
 const json=new TextDecoder('utf-8',{fatal:true}).decode(bytes),source=JSON.parse(json);if(!source||typeof source!=='object'||Array.isArray(source)||source.companyId!==c.companyId)throw settingsConflict();return {source:source as Record<string,any>,json};
}
