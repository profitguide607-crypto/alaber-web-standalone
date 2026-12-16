import type { DatabaseSync } from 'node:sqlite';
import { createHmac,timingSafeEqual,randomBytes } from 'node:crypto';
import { definitionGeneration } from '../auth/native-definition-reconcile-review';
import { companySettingsState,applyCompanySettings,settingsOwner } from './native-company-settings-state';
import { settingsConflict,settingsHash,appendSettingsHistory } from './native-company-settings-journal';
import { parseSettingsCommand,stageSettings,settingsSource,bytesHash } from './native-company-settings-transfer';
const sign=(v:unknown,secret:string)=>createHmac('sha256',Buffer.from(secret,'hex')).update('native-company-settings-v1\0'+JSON.stringify(v)).digest('hex');
const cache=new WeakMap<DatabaseSync,{token:string;generation:string;bytes:Buffer;seen:Set<number>}>();
function verify(token:Record<string,unknown>|undefined,expected:Record<string,unknown>,secret:string){
 if(!token||Array.isArray(token)||typeof token.proof!=='string'||!/^[a-f0-9]{64}$/.test(token.proof))throw settingsConflict();const {proof,...v}=token;
 if(!timingSafeEqual(Buffer.from(proof,'hex'),Buffer.from(sign(v,secret),'hex'))||settingsHash(v)!==settingsHash(expected)||typeof v.expires_at!=='number'||v.expires_at<Date.now()||v.expires_at>Date.now()+120000)throw settingsConflict();
}
export function reconcileNativeCompanySettings(db:DatabaseSync,body:unknown,workspace:string,secret:string){
 const {c,phase}=parseSettingsCommand(body,workspace);if(!/^[a-f0-9]{64}$/.test(secret))throw settingsConflict();
 const finish=<T>(value:T)=>{if(Buffer.byteLength(JSON.stringify(value))>8192)throw settingsConflict();db.exec('COMMIT');return value;};
 db.exec('BEGIN IMMEDIATE');
 try{
  if(phase==='status'||phase==='chunk')return finish(stageSettings(db,c,phase));
  const authority=settingsOwner(db,c),staged=settingsSource(db,c),source=staged.source;
  // The first independent-purpose check validates the entire original source
  // and references. The second additionally binds canonical rows/generation.
  const state=companySettingsState(db,c,source);
  const base={workspace_id:workspace,company_id:c.companyId,owner_user_id:c.ownerId,identity_request_hash:c.identityRequestHash,kind:c.kind,source_hash:c.sourceHash,transfer_id:c.transferId,challenge:c.challenge,definition_hash:settingsHash(authority.definitions),grants_permissions:false,business_data_imported:false,authority_activated:false};
  const first={...base,protocol:'native-company-settings-review1-v1',reviewer:'native-company-settings-original-source-and-ownership-v1',expires_at:Date.now()+120000};
  if(phase==='review1'){cache.delete(db);return finish({...first,proof:sign(first,secret)});}
  verify(c.review1,{...first,expires_at:c.review1?.expires_at},secret);
  if(!state.deltas.length)throw settingsConflict();
  const bytes=Buffer.from(JSON.stringify(state.deltas));if(bytes.length>64*1024*1024)throw settingsConflict();
  const second={...base,protocol:'native-company-settings-review2-v1',reviewer:state.reviewer,review1_proof:c.review1!.proof,target_hash:state.targetHash,changed_count:state.deltas.length,review_hash:bytesHash(bytes),review_bytes:bytes.length,review_chunks:Math.ceil(bytes.length/4096),review_chunk_bytes:4096,expires_at:c.review1!.expires_at,...state.extra};
  if(phase==='review2'){const token={...second,proof:sign(second,secret)};cache.set(db,{token:settingsHash(token),generation:definitionGeneration(db),bytes,seen:new Set()});return finish(token);}
  verify(c.review2,second,secret);
  const entry=cache.get(db);if(!entry||entry.token!==settingsHash(c.review2)||entry.generation!==definitionGeneration(db)||bytesHash(entry.bytes)!==second.review_hash)throw settingsConflict();
  if(phase==='review-page'){
   if(!Number.isSafeInteger(c.chunkIndex)||c.chunkIndex!<0||c.chunkIndex!>=second.review_chunks||(!entry.seen.has(c.chunkIndex!)&&c.chunkIndex!==entry.seen.size))throw settingsConflict();
   const chunk=entry.bytes.subarray(c.chunkIndex!*4096,Math.min(entry.bytes.length,(c.chunkIndex!+1)*4096));entry.seen.add(c.chunkIndex!);
   const result={...base,protocol:c.protocol,target_hash:state.targetHash,review_hash:second.review_hash,review_bytes:bytes.length,total_chunks:second.review_chunks,chunk_index:c.chunkIndex,chunk_hash:bytesHash(chunk),chunk_base64:chunk.toString('base64'),expires_at:c.review1!.expires_at};return finish({...result,proof:sign(result,secret)});
  }
  if(entry.seen.size!==second.review_chunks)throw settingsConflict();
  const pre={...base,protocol:'native-company-settings-prepare-v1',review1_proof:c.review1!.proof,review2_proof:c.review2!.proof,target_hash:state.targetHash,technical_preflight_only:true,human_approval_recorded:false,owner_confirmations_required:1,expires_at:c.review1!.expires_at};
  if(phase==='prepare'){const result={...pre,nonce:randomBytes(32).toString('hex')};return finish({...result,proof:sign(result,secret)});}
  if(!c.preflight||typeof c.preflight.nonce!=='string'||!/^[a-f0-9]{64}$/.test(c.preflight.nonce))throw settingsConflict();verify(c.preflight,{...pre,nonce:c.preflight.nonce},secret);cache.delete(db);
  const commandHash=settingsHash(body),operation='native-company-settings-'+commandHash;
  applyCompanySettings(db,c,state,operation);
  const result={...base,protocol:c.protocol,operation_id:operation,command_hash:commandHash,target_hash:state.targetHash,review1_proof:c.review1!.proof,review2_proof:c.review2!.proof,preflight_proof:c.preflight.proof,changed_count:state.deltas.length,owner_confirmations_required:1,settings_reconciled:true,...state.extra};
  db.prepare("INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,'identity.native_company_settings_reconciled',?,?,?)").run(operation,c.ownerId,'company_'+c.kind,c.companyId,JSON.stringify(result));
  appendSettingsHistory(db,{workspace,company:c.companyId,kind:c.kind,owner:c.ownerId,source,sourceJson:staged.json,receipt:result});
  if(db.prepare('PRAGMA foreign_key_check').all().length)throw settingsConflict();return finish(result);
 }catch(error){db.exec('ROLLBACK');throw error;}
}
