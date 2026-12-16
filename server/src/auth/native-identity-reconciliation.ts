import { BadRequestException } from '@nestjs/common';
import { createHmac,timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { activeCompanyManagers } from '../accounting/native-company-role';
import { nativePlanHash } from './native-permission-plan';
import { nativeIdentityReconcileState,identityReconcileConflict,IdentityReconcileInput } from './native-identity-reconcile-state';
const prefix='native-identity-reconcile-',hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9._:-]{1,160}$/.test(v);
const bad=()=>new BadRequestException('native_identity_reconcile_command_invalid');
const sign=(value:unknown,secret:string)=>createHmac('sha256',Buffer.from(secret,'hex')).update('native-identity-reconcile-v1\0'+JSON.stringify(value)).digest('hex');
function command(body:unknown,workspace:string){
 if(!body||typeof body!=='object'||Array.isArray(body))throw bad();
 const c=body as IdentityReconcileInput&{protocol:string;confirmed?:boolean;preview?:Record<string,unknown>};
 const commit=c.protocol===prefix+'commit-v1';
 const keys=['protocol','workspaceId','ownerId','identity','identityRequestHash','targets','challenge',...(commit?['confirmed','preview']:[])];
 if((!commit&&c.protocol!==prefix+'preview-v1')||Object.keys(c).sort().join(',')!==keys.sort().join(',')||c.workspaceId!==workspace||!id(c.ownerId)||!hex(c.identityRequestHash)||!hex(c.challenge)||!Array.isArray(c.targets)||!c.targets.length||c.targets.length>1000||(commit&&c.confirmed!==true))throw bad();
 let last='';for(const user of c.targets){if(!id(user)||user<=last)throw bad();last=user;}
 return {...c,commit};
}

/** Same private sealed transport and local owner proof, read-only HMAC preview
 * then a separate CAS commit. No role/company/business/ownership activation.
 * Receipts contain field deltas and credential-change BOOLEAN, never verifiers.
 */
export function reconcileNativeIdentities(db:DatabaseSync,body:unknown,workspace:string,secret:string){
 const c=command(body,workspace);if(!hex(secret))throw bad();
 db.exec('BEGIN IMMEDIATE');
 try{
  const commandHash=nativePlanHash(body),operationId='native-identity-reconcile-'+commandHash;
  if(c.commit){
   const old=db.prepare('SELECT command_hash,receipt_json FROM native_identity_reconciliations WHERE operation_id=? AND workspace_id=?').get(operationId,workspace);
   if(old){if(old.command_hash!==commandHash)throw identityReconcileConflict();const r=JSON.parse(old.receipt_json as string);db.exec('COMMIT');return r;}
  }
  const state=nativeIdentityReconcileState(db,c);
  const users=state.changes.map(u=>({user_id:u.userId,fields:u.fields,credential_changed:u.credentialChanged,sessions_to_revoke:u.sessionsToRevoke}));
  const base={protocol:prefix+'preview-v1',workspace_id:workspace,owner_user_id:c.ownerId,identity_request_hash:c.identityRequestHash,challenge:c.challenge,target_hash:state.targetHash,users,changed_user_count:state.changedUsers,
   grants_permissions:false,business_data_imported:false,authority_activated:false,phone_ownership_verified:false};
  if(!c.commit){const value={...base,expires_at:Date.now()+90_000};db.exec('COMMIT');return {...value,proof:sign(value,secret)};}
  const p=c.preview;if(!p||typeof p!=='object'||Array.isArray(p)||!hex(p.proof))throw bad();
  const {proof,...value}=p;
  if(!timingSafeEqual(Buffer.from(proof,'hex'),Buffer.from(sign(value,secret),'hex'))||typeof value.expires_at!=='number'||value.expires_at<Date.now()||value.expires_at>Date.now()+90_000||nativePlanHash(value)!==nativePlanHash({...base,expires_at:value.expires_at})||!state.changedUsers)throw identityReconcileConflict();
  const companies=db.prepare('SELECT id FROM companies').all().map(c=>c.id as string);
  const managed=companies.filter(company=>activeCompanyManagers(db,company).length>0);
  for(const u of state.changes){
   if(!u.changed)continue;
   const n=u.next,status=!n.isActive?'suspended':n.mustChangePassword?'pending':'active';
   db.prepare("UPDATE users SET email=?,phone=?,password_hash=?,display_name=?,status=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?")
    .run(n.loginIdentifier,n.loginPhone,n.verifier,n.displayName,status,u.userId);
   db.prepare('UPDATE account_contacts SET email=?,phone=?,duplicate_acknowledged=1 WHERE user_id=?').run(n.contactEmail,n.contactPhone,u.userId);
   if(u.securityChanged)db.prepare("UPDATE refresh_sessions SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE user_id=? AND revoked_at IS NULL").run(u.userId);
  }
  for(const company of managed)if(!activeCompanyManagers(db,company).length)throw identityReconcileConflict();
  const result={...base,protocol:prefix+'commit-v1',operation_id:operationId,command_hash:commandHash,identities_reconciled:true};
  db.prepare('INSERT INTO native_identity_reconciliations(operation_id,workspace_id,owner_user_id,identity_request_hash,target_hash,command_hash,receipt_json) VALUES(?,?,?,?,?,?,?)')
   .run(operationId,workspace,c.ownerId,c.identityRequestHash,state.targetHash,commandHash,JSON.stringify(result));
  db.prepare("INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,'identity.native_identity_reconciliation','workspace',?,?)").run(operationId,c.ownerId,workspace,JSON.stringify(result));
  if(db.prepare('PRAGMA foreign_key_check').get())throw identityReconcileConflict();
  db.exec('COMMIT');return result;
 }catch(error){db.exec('ROLLBACK');if(error instanceof BadRequestException)throw error;throw identityReconcileConflict();}
}
