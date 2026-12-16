import { appendDefinitionJournal,definitionJournalReceipt } from './native-definition-reconcile-journal';
import { rememberDefinitionReview,nativeDefinitionReviewChunk,reviewHash } from './native-definition-reconcile-review';
import { createHmac,timingSafeEqual } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import { nativePlanHash } from './native-permission-plan';
import { applyDefinitionChanges,definitionConflict } from './native-definition-reconcile-mapping';
import { parseDefinitionReconcile,stageNativeDefinitionReconcile,verifyDefinitionOwner } from './native-definition-reconcile-storage';
import { nativeDefinitionReconcileState } from './native-definition-reconcile-state';
const sign=(v:unknown,secret:string)=>createHmac('sha256',Buffer.from(secret,'hex')).update('native-definition-reconcile-v1\0'+JSON.stringify(v)).digest('hex');
export function reconcileNativeDefinitions(db:DatabaseSync,body:unknown,workspace:string,secret:string){
 const {c,phase}=parseDefinitionReconcile(body,workspace);if(!/^[a-f0-9]{64}$/.test(secret))throw definitionConflict();
 db.exec('BEGIN IMMEDIATE');
 try{
  if(phase==='status'||phase==='chunk'){const r=stageNativeDefinitionReconcile(db,c,phase);db.exec('COMMIT');return r;}
  if(phase==='review'){const r=nativeDefinitionReviewChunk(db,c);db.exec('COMMIT');return r;}
  const commandHash=nativePlanHash(body),operationId='native-definition-reconcile-'+commandHash;
  if(phase==='commit'){
   verifyDefinitionOwner(db,c,true);
   const old=definitionJournalReceipt(db,workspace,operationId,commandHash);
   if(old){db.exec('COMMIT');return old;}
  }
  const state=nativeDefinitionReconcileState(db,c),reviewBytes=Buffer.from(JSON.stringify(state.deltas));
  if(reviewBytes.length>64*1024*1024)throw definitionConflict();
  const base={protocol:'native-definition-reconcile-preview-v1',workspace_id:workspace,owner_user_id:c.ownerId,identity_request_hash:c.identityRequestHash,
   transfer_id:c.transferId,manifest_hash:c.manifestHash,challenge:c.challenge,target_hash:state.targetHash,review_hash:reviewHash(reviewBytes),review_bytes:reviewBytes.length,review_chunks:Math.ceil(reviewBytes.length/4096),changed_record_count:state.changedRecords,grants_permissions:false,business_data_imported:false,authority_activated:false};
  if(phase==='preview'){const r={...base,expires_at:Date.now()+90_000},preview={...r,proof:sign(r,secret)};db.exec('COMMIT');rememberDefinitionReview(db,preview,reviewBytes);return preview;}
  const p=c.preview;if(!p||typeof p!=='object'||Array.isArray(p)||typeof p.proof!=='string'||!/^[a-f0-9]{64}$/.test(p.proof))throw definitionConflict();
  const {proof,...value}=p;
  if(!timingSafeEqual(Buffer.from(proof,'hex'),Buffer.from(sign(value,secret),'hex'))||typeof value.expires_at!=='number'||value.expires_at<Date.now()||value.expires_at>Date.now()+90_000||nativePlanHash(value)!==nativePlanHash({...base,expires_at:value.expires_at})||!state.changedRecords)throw definitionConflict();
  applyDefinitionChanges(db,state.changes);
  const result={...base,protocol:c.protocol,operation_id:operationId,command_hash:commandHash,definitions_reconciled:true};
  db.prepare("INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,'identity.native_definition_reconciliation','workspace',?,?)")
   .run(operationId,c.ownerId,workspace,JSON.stringify(result));
  appendDefinitionJournal(db,{operationId,workspace,owner:c.ownerId,manifestHash:c.manifestHash,targetHash:state.targetHash,commandHash,sourceJson:state.sourceJson,receipt:result});
  if(db.prepare('PRAGMA foreign_key_check').get())throw definitionConflict();db.exec('COMMIT');return result;
 }catch(error){db.exec('ROLLBACK');if(error instanceof BadRequestException)throw error;throw definitionConflict();}
}
