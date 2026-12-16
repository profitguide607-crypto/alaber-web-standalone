import { BadRequestException } from '@nestjs/common';
import { createHmac,timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { nativeChangedPermissionState } from './native-changed-permission-state';
import { activeCompanyManagers } from '../accounting/native-company-role';
import { nativePlanHash } from './native-permission-plan';
import { nativeReconcileState,reconcileConflict,ReconcileInput } from './native-permission-reconcile-state';
const prefix='native-permission-reconcile-';
const hex=(v:unknown):v is string=>typeof v==='string'&&v.length===64&&/^[a-f0-9]{64}$/.test(v);
const id=(v:unknown):v is string=>typeof v==='string'&&v.length<=160&&/^[A-Za-z0-9._:-]+$/.test(v);
const bad=()=>new BadRequestException('native_permission_reconcile_command_invalid');
const sign=(value:unknown,secret:string)=>createHmac('sha256',secret).update('native-permission-reconcile-v1\0'+JSON.stringify(value)).digest('hex');
function command(body:unknown,workspace:string){
 if(!body||typeof body!=='object'||Array.isArray(body))throw bad();
 const c=body as ReconcileInput&{protocol:string;confirmed?:boolean;preview?:Record<string,unknown>};
 const commit=c.protocol===prefix+'commit-v1';
 const fields=['protocol','workspaceId','ownerId','identity','identityRequestHash','definitionManifestHash','sourcePermissionHash','targets','challenge',...(c.policy===undefined?[]:['policy','definitionManifest']),...(commit?['preview','confirmed']:[])];
 if((c.policy!==undefined&&c.policy!=='changed-source-permissions-v1')||(!commit&&c.protocol!==prefix+'preview-v1')||Object.keys(c).sort().join(',')!==fields.sort().join(',')||c.workspaceId!==workspace||!id(c.ownerId)||
  !hex(c.identityRequestHash)||!hex(c.definitionManifestHash)||!hex(c.sourcePermissionHash)||!hex(c.challenge)||!Array.isArray(c.targets)||
  !c.targets.length||c.targets.length>1000||(commit&&c.confirmed!==true))throw bad();
 let last='';for(const t of c.targets){if(!t||Object.keys(t).sort().join(',')!=='companyId,userId'||!id(t.userId)||!id(t.companyId))throw bad();
  const key=t.userId+'\0'+t.companyId;if(key<=last)throw bad();last=key;}
 return {...c,commit};
}

/** Read-only preview + separately consented CAS restore of ORIGINAL bindings.
 * Append-only reconciliation receipts are separate from first-import receipts.
 * Replay is historical only; it never executes restoration a second time.
 */
export function reconcileNativePermissions(db:DatabaseSync,body:unknown,workspace:string,secret:string){
 const c=command(body,workspace);if(!hex(secret))throw bad();
 db.exec('BEGIN IMMEDIATE');
 try{
  const commandHash=nativePlanHash(body),operationId='native-reconcile-'+commandHash;
  if(c.commit){
   const old=db.prepare('SELECT command_hash,receipt_json FROM native_permission_reconciliations WHERE operation_id=? AND workspace_id=?').get(operationId,workspace);
   if(old){if(old.command_hash!==commandHash)throw reconcileConflict();const receipt=JSON.parse(old.receipt_json as string);db.exec('COMMIT');return receipt;}
  }
  const changedPolicy=c.policy==='changed-source-permissions-v1';
  const state=changedPolicy?nativeChangedPermissionState(db,c):nativeReconcileState(db,c);
  const scopes=state.changes.map(t=>({user_id:t.userId,company_id:t.companyId,missing:t.missing,permission_count:t.permissions.length,...(changedPolicy?{permissions_before:(t as ReturnType<typeof nativeChangedPermissionState>['changes'][number]).before,permissions_after:t.permissions,added:(t as ReturnType<typeof nativeChangedPermissionState>['changes'][number]).added,removed:(t as ReturnType<typeof nativeChangedPermissionState>['changes'][number]).removed,role_id:t.roleId,role_code:(t as ReturnType<typeof nativeChangedPermissionState>['changes'][number]).roleCode}: {})}));
  const base={protocol:prefix+'preview-v1',workspace_id:workspace,owner_user_id:c.ownerId,identity_request_hash:c.identityRequestHash,
   definition_manifest_hash:c.definitionManifestHash,source_permission_hash:c.sourcePermissionHash,challenge:c.challenge,target_hash:state.targetHash,
   scopes,restored_scope_count:state.additions,...(changedPolicy?{changed_source_policy:true}:{}),authority_activated:false,business_data_imported:false};
  if(!c.commit){
   const value={...base,expires_at:Date.now()+90_000};
   db.exec('COMMIT');return {...value,proof:sign(value,secret)};
  }
  const preview=c.preview;if(!preview||typeof preview!=='object'||Array.isArray(preview)||!hex(preview.proof))throw bad();
  const {proof,...value}=preview;
  if(!timingSafeEqual(Buffer.from(proof,'hex'),Buffer.from(sign(value,secret),'hex'))||
    typeof value.expires_at!=='number'||value.expires_at<Date.now()||value.expires_at>Date.now()+90_000||
    nativePlanHash(value)!==nativePlanHash({...base,expires_at:value.expires_at})||!state.additions)throw reconcileConflict();
  const previouslyManaged=new Set(c.targets.map(t=>t.companyId).filter(company=>activeCompanyManagers(db,company).length>0));
  for(const t of state.changes){
   if(changedPolicy){
    const next=t as ReturnType<typeof nativeChangedPermissionState>['changes'][number];if(!next.changed)continue;
    if(!next.roleExists){
      db.prepare("INSERT INTO roles(id,code,name,is_system) VALUES(?,?,?,0)").run(next.roleId,next.roleCode,'صلاحيات شركة معتمدة');
      for(const p of next.permissions)db.prepare('INSERT INTO role_permissions(role_id,permission_id) VALUES(?,(SELECT id FROM permissions WHERE code=?))').run(next.roleId,p);
    }
    for(const binding of next.bindings)db.prepare('DELETE FROM user_company_roles WHERE user_id=? AND company_id=? AND role_id=?').run(next.userId,next.companyId,binding.role_id);
   }else if(!t.missing)continue;
   if(!t.access)db.prepare('INSERT INTO user_company_access(user_id,company_id,granted_by) VALUES(?,?,?)').run(t.userId,t.companyId,c.ownerId);
   db.prepare('INSERT INTO user_company_roles(user_id,company_id,role_id,granted_by) VALUES(?,?,?,?)').run(t.userId,t.companyId,t.roleId,c.ownerId);
  }
  for(const company of previouslyManaged)if(!activeCompanyManagers(db,company).length)throw reconcileConflict();
  const result={protocol:prefix+'commit-v1',workspace_id:workspace,owner_user_id:c.ownerId,operation_id:operationId,command_hash:commandHash,
   source_permission_hash:c.sourcePermissionHash,target_hash:state.targetHash,restored_scope_count:state.additions,scopes,
   permissions_reconciled:true,grants_permissions:true,...(changedPolicy?{changed_source_policy:true}:{}),authority_activated:false,business_data_imported:false};
  db.prepare('INSERT INTO native_permission_reconciliations(operation_id,workspace_id,owner_user_id,source_permission_hash,target_hash,command_hash,receipt_json) VALUES(?,?,?,?,?,?,?)')
    .run(operationId,workspace,c.ownerId,c.sourcePermissionHash,state.targetHash,commandHash,JSON.stringify(result));
  db.prepare("INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,'identity.native_permission_reconciliation','workspace',?,?)")
    .run(operationId,c.ownerId,workspace,JSON.stringify(result));
  if(db.prepare('PRAGMA foreign_key_check').get())throw reconcileConflict();db.exec('COMMIT');return result;
 }catch(error){db.exec('ROLLBACK');if(error instanceof BadRequestException)throw error;throw reconcileConflict();}
}
