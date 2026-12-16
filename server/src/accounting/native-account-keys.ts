import type { DatabaseSync } from 'node:sqlite';
import { createHmac,timingSafeEqual,randomBytes } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { nativePlanHash } from '../auth/native-permission-plan';
import { parseAccountKeyCommand,reviewKeySource,reviewKeyTarget,keyConflict,keyScope } from './native-account-key-review';
import { accountKeyReviewSummary,rememberAccountKeyPages,accountKeyReviewPage,requireCompleteAccountKeyPages,forgetAccountKeyPages } from './native-account-key-pages';
const sign=(v:unknown,secret:string)=>createHmac('sha256',Buffer.from(secret,'hex')).update('native-account-keys-v1\0'+JSON.stringify(v)).digest('hex');
function verified(token:Record<string,unknown>|undefined,expected:Record<string,unknown>,secret:string){
 if(!token||Array.isArray(token)||typeof token.proof!=='string'||!/^[a-f0-9]{64}$/.test(token.proof))throw keyConflict();
 const {proof,...value}=token;
 if(!timingSafeEqual(Buffer.from(proof,'hex'),Buffer.from(sign(value,secret),'hex'))||nativePlanHash(value)!==nativePlanHash(expected)||typeof value.expires_at!=='number'||value.expires_at<Date.now()||value.expires_at>Date.now()+120_000)throw keyConflict();
}
/** Only reachable through the existing sealed loopback owner-import route.
 * Schema <=082 suffices. These two mechanical checks are NOT independent human
 * technical reviews. Signed messages are NOT proof of human owner consent.
 * One human owner approval is sufficient per latest owner instruction.
 * prepare/legacy approval1 are technical preflight only, never human consent.
 * Runtime business quarantine remains closed; 083 is not needed by this action.
 */
export function bindNativeAccountKeys(db:DatabaseSync,body:unknown,workspace:string,secret:string){
 const {c,phase}=parseAccountKeyCommand(body,workspace);if(!/^[a-f0-9]{64}$/.test(secret)||Buffer.byteLength(JSON.stringify(body),'utf8')>1024*1024)throw keyConflict();
 const finish=<T>(result:T):T=>{if(Buffer.byteLength(JSON.stringify(result),'utf8')>8192)throw keyConflict();db.exec('COMMIT');return result;};
 db.exec('BEGIN IMMEDIATE');
 try{
  const source=reviewKeySource(db,c),bindingHash=source.bindingHash;
  if(db.prepare('SELECT 1 FROM idempotency_records WHERE scope=? AND idempotency_key=?').get(keyScope(workspace),bindingHash))throw keyConflict();
  const base={workspace_id:workspace,owner_user_id:c.ownerId,identity_request_hash:c.identityRequestHash,binding_hash:bindingHash,source_hash:source.sourceHash,challenge:c.challenge,grants_permissions:false,business_data_imported:false,authority_activated:false};
  const first={...base,protocol:'native-account-keys-review1-v1',reviewer:source.reviewer,expires_at:Date.now()+120_000};
  if(phase==='review1'){forgetAccountKeyPages(db);return finish({...first,proof:sign(first,secret)});}
  verified(c.review1,{...first,expires_at:c.review1?.expires_at},secret);
  const target=reviewKeyTarget(db,c);
  if(!target.changed)throw keyConflict();
  const deltas=target.rows.map(r=>({company_id:r.binding.companyId,account_id:r.binding.accountId,code:r.row.code,name_ar:r.row.name_ar,name_en:r.row.name_en,key:r.binding.key,before:r.row.system_key,after:r.binding.key}));
  const fullSecond={...base,protocol:'native-account-keys-review2-v1',reviewer:target.reviewer,review1_proof:c.review1!.proof,target_hash:target.targetHash,deltas,changed_count:target.changed,expires_at:c.review1!.expires_at};
  const reviewBytes=Buffer.from(JSON.stringify(deltas),'utf8'),paged=Buffer.byteLength(JSON.stringify(fullSecond),'utf8')>4096;
  const second:Record<string,unknown>=paged?accountKeyReviewSummary(fullSecond,reviewBytes):fullSecond;
  const signedSecond={...second,proof:sign(second,secret)};
  if(phase==='review2'){if(paged)rememberAccountKeyPages(db,second,reviewBytes);return finish(signedSecond);}
  verified(c.review2,second,secret);
  if(phase==='review-page'){
   if(!paged)throw keyConflict();
   const page={...base,protocol:c.protocol,target_hash:target.targetHash,expires_at:c.review1!.expires_at,...accountKeyReviewPage(db,second,c.chunkIndex!)};
   return finish({...page,proof:sign(page,secret)});
  }
  if(paged)requireCompleteAccountKeyPages(db,second);
  const approval={...base,protocol:'native-account-keys-approval1-v1',review1_proof:c.review1!.proof,review2_proof:c.review2!.proof,target_hash:target.targetHash,approval_nonce:c.approval1?.approval_nonce??randomBytes(32).toString('hex'),approval1_recorded:true,technical_preflight_only:true,human_approval_recorded:false,owner_approvals_required:1,canonical_committed:false,expires_at:c.review1!.expires_at};
  if(phase==='prepare'||phase==='approval1')return finish({...approval,proof:sign(approval,secret)});
  if(typeof approval.approval_nonce!=='string'||!/^[a-f0-9]{64}$/.test(approval.approval_nonce))throw keyConflict();
  verified(c.approval1,approval,secret);
  for(const r of target.rows){
   if(!r.changed)continue;
   const changed=db.prepare('UPDATE accounts SET system_key=? WHERE id=? AND company_id=? AND system_key IS NULL').run(r.binding.key,r.binding.accountId,r.binding.companyId);
   if(changed.changes!==1)throw keyConflict();
  }
  const result={...base,protocol:c.protocol,operation_id:bindingHash,target_hash:target.targetHash,review1_proof:c.review1!.proof,review2_proof:c.review2!.proof,
   approval1_proof:c.approval1!.proof,approval2_command_hash:nativePlanHash(body),changed_count:target.changed,provenance_contract:'changed-rows-only-v1',owner_approvals_required:1,bindings:target.rows.filter(r=>r.changed).map(({binding:b})=>({companyId:b.companyId,accountId:b.accountId,key:b.key})),keys_bound:true};
  const json=JSON.stringify(result);
  db.prepare('INSERT INTO idempotency_records(scope,idempotency_key,request_hash,response_json) VALUES(?,?,?,?)').run(keyScope(workspace),bindingHash,bindingHash,json);
  db.prepare("INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,'identity.native_account_keys_bound','workspace',?,?)").run(bindingHash,c.ownerId,workspace,json);
  if(db.prepare('PRAGMA foreign_key_check').get())throw keyConflict();const committed=finish(result);forgetAccountKeyPages(db);return committed;
 }catch(error){db.exec('ROLLBACK');if(error instanceof BadRequestException)throw error;throw keyConflict();}
}
