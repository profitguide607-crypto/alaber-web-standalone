import type { DatabaseSync } from 'node:sqlite';
import { createHmac,timingSafeEqual,randomBytes,createHash } from 'node:crypto';
import { nativePlanHash } from '../auth/native-permission-plan';
import { definitionGeneration } from '../auth/native-definition-reconcile-review';
import { parsePolicyCommand,reviewPolicySource,policyConflict } from './native-company-policy-source';
import { reviewPolicyTarget,applyPolicyTarget } from './native-company-policy-state';
import { appendPolicyJournal } from './native-company-policy-journal';
const sign=(value:unknown,secret:string)=>createHmac('sha256',Buffer.from(secret,'hex')).update('native-company-policy-v1\0'+JSON.stringify(value)).digest('hex');
const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const cache=new WeakMap<DatabaseSync,{token:string;generation:string;bytes:Buffer;seen:Set<number>}>();
function verify(token:Record<string,unknown>|undefined,expected:Record<string,unknown>,secret:string){
 if(!token||Array.isArray(token)||typeof token.proof!=='string'||!/^[a-f0-9]{64}$/.test(token.proof))throw policyConflict();
 const {proof,...value}=token;
 if(!timingSafeEqual(Buffer.from(proof,'hex'),Buffer.from(sign(value,secret),'hex'))||nativePlanHash(value)!==nativePlanHash(expected)||typeof value.expires_at!=='number'||value.expires_at<Date.now()||value.expires_at>Date.now()+120000)throw policyConflict();
}
export function reconcileNativeCompanyPolicy(db:DatabaseSync,body:unknown,workspace:string,secret:string){
 const {c,phase}=parsePolicyCommand(body,workspace);
 if(!/^[a-f0-9]{64}$/.test(secret))throw policyConflict();
 const finish=<T>(value:T)=>{if(Buffer.byteLength(JSON.stringify(value))>8192)throw policyConflict();db.exec('COMMIT');return value;};
 db.exec('BEGIN IMMEDIATE');
 try{
  const source=reviewPolicySource(db,c);
  const base={workspace_id:workspace,company_id:c.companyId,owner_user_id:c.ownerId,identity_request_hash:c.identityRequestHash,source_payload_hash:nativePlanHash(c.source),source_hash:source.sourceHash,source_has_history:c.sourceHasHistory,challenge:c.challenge,grants_permissions:false,business_data_imported:false,authority_activated:false};
  const first={...base,protocol:'native-company-policy-review1-v1',reviewer:source.reviewer,expires_at:Date.now()+120000};
  if(phase==='review1'){cache.delete(db);return finish({...first,proof:sign(first,secret)});}
  verify(c.review1,{...first,expires_at:c.review1?.expires_at},secret);
  const state=reviewPolicyTarget(db,c),bytes=Buffer.from(JSON.stringify(state.deltas));
  if(!state.deltas.length||bytes.length>128*1024)throw policyConflict();
  const second={...base,protocol:'native-company-policy-review2-v1',reviewer:state.reviewer,review1_proof:c.review1!.proof,target_hash:state.targetHash,target_revision:state.targetRevision,changed_count:state.deltas.length,source_revision:c.source.revision,mappings_configured:source.flags.configured,mappings_partial:source.flags.partial,review_hash:hash(bytes),review_bytes:bytes.length,review_chunks:Math.ceil(bytes.length/4096),review_chunk_bytes:4096,expires_at:c.review1!.expires_at};
  if(phase==='review2'){
   const result={...second,proof:sign(second,secret)};
   cache.set(db,{token:nativePlanHash(result),generation:definitionGeneration(db),bytes,seen:new Set()});return finish(result);
  }
  verify(c.review2,second,secret);
  const entry=cache.get(db);
  if(!entry||entry.token!==nativePlanHash(c.review2)||entry.generation!==definitionGeneration(db)||hash(entry.bytes)!==second.review_hash)throw policyConflict();
  if(phase==='review-page'){
   if(!Number.isSafeInteger(c.chunkIndex)||c.chunkIndex!<0||c.chunkIndex!>=second.review_chunks||(!entry.seen.has(c.chunkIndex!)&&c.chunkIndex!==entry.seen.size))throw policyConflict();
   const part=entry.bytes.subarray(c.chunkIndex!*4096,Math.min(entry.bytes.length,(c.chunkIndex!+1)*4096));entry.seen.add(c.chunkIndex!);
   const page={...base,protocol:c.protocol,target_hash:state.targetHash,review_hash:second.review_hash,review_bytes:bytes.length,total_chunks:second.review_chunks,chunk_index:c.chunkIndex,chunk_hash:hash(part),chunk_base64:part.toString('base64'),expires_at:c.review1!.expires_at};
   return finish({...page,proof:sign(page,secret)});
  }
  if(entry.seen.size!==second.review_chunks)throw policyConflict();
  const pre={...base,protocol:'native-company-policy-prepare-v1',review1_proof:c.review1!.proof,review2_proof:c.review2!.proof,target_hash:state.targetHash,target_revision:state.targetRevision,technical_preflight_only:true,human_approval_recorded:false,owner_confirmations_required:1,expires_at:c.review1!.expires_at};
  if(phase==='prepare'){
   const value={...pre,nonce:randomBytes(32).toString('hex')};return finish({...value,proof:sign(value,secret)});
  }
  if(!c.preflight||typeof c.preflight.nonce!=='string'||!/^[a-f0-9]{64}$/.test(c.preflight.nonce))throw policyConflict();
  verify(c.preflight,{...pre,nonce:c.preflight.nonce},secret);
  cache.delete(db);
  const commandHash=nativePlanHash(body),operation='native-company-policy-'+commandHash;
  if(db.prepare('SELECT 1 FROM idempotency_records WHERE scope=? AND idempotency_key=?').get('native-company-policy-v1:'+workspace+':'+c.companyId,operation))throw policyConflict();
  applyPolicyTarget(db,c,state.targetRevision);
  const result={...base,protocol:c.protocol,operation_id:operation,command_hash:commandHash,review1_proof:c.review1!.proof,review2_proof:c.review2!.proof,preflight_proof:c.preflight.proof,target_hash:state.targetHash,source_revision:c.source.revision,target_revision:state.targetRevision+1,changed_count:state.deltas.length,mappings_configured:source.flags.configured,policy_reconciled:true,owner_confirmations_required:1};
  db.prepare("INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,'identity.native_company_policy_reconciliation','company_accounting_policy',?,?)").run(operation,c.ownerId,c.companyId,JSON.stringify(result));
  appendPolicyJournal(db,{workspace,company:c.companyId,owner:c.ownerId,source:c.source,sourceHasHistory:c.sourceHasHistory,receipt:result});
  if(db.prepare('PRAGMA foreign_key_check').all().length)throw policyConflict();
  return finish(result);
 }catch(error){db.exec('ROLLBACK');throw error;}
}
