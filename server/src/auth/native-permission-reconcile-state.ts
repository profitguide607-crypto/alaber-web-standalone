import { ConflictException } from '@nestjs/common';
import { definitionJournalState } from './native-definition-reconcile-journal';
import type { DatabaseSync } from 'node:sqlite';
import { prepareNativeIdentity } from './native-identity-manifest';
import { nativePlanHash, NativePermissionPlan } from './native-permission-plan';
export const reconcileConflict=()=>new ConflictException('native_permission_reconciliation_requires_review');
export type PermissionTarget={userId:string;companyId:string};
export type ReconcileInput={workspaceId:string;ownerId:string;identity:unknown;identityRequestHash:string;
 definitionManifestHash:string;sourcePermissionHash:string;targets:PermissionTarget[];challenge:string;policy?:string;definitionManifest?:unknown};

/** Original source and current canonical credentials must still agree. This is
 * a bounded restore of original bindings, never changed-source identity repair.
 */
export function nativeReconcileState(db:DatabaseSync,c:ReconcileInput){
 // Use the approved <=082 journal and read-only historical compatibility.
 // Migration 083 stays deferred; absence of its table must not break review.
 // A changed or malformed journal must still block original-binding restore.
 const definitions=definitionJournalState(db,c.workspaceId);
 if(definitions.entries.length||definitions.legacy.length)throw reconcileConflict();
 if(db.prepare('SELECT receipt_json FROM native_permission_reconciliations WHERE workspace_id=?').all(c.workspaceId).some(r=>JSON.parse(r.receipt_json as string).changed_source_policy===true))throw reconcileConflict();
 const prepared=prepareNativeIdentity(c.identity,c.workspaceId),original=db.prepare('SELECT * FROM native_permission_imports WHERE workspace_id=?').get(c.workspaceId);
 if(!original||original.owner_user_id!==c.ownerId||original.request_hash!==c.sourcePermissionHash||original.identity_request_hash!==c.identityRequestHash||
   original.definition_manifest_hash!==c.definitionManifestHash||prepared.requestHash!==c.identityRequestHash||prepared.manifest.ownerId!==c.ownerId)throw reconcileConflict();
 const plan=JSON.parse(original.plan_json as string) as NativePermissionPlan;
 const owner=prepared.users.find(u=>u.id===c.ownerId);
 if(!owner?.isWorkspaceOwner||!owner.isActive||owner.mustChangePassword)throw reconcileConflict();
 for(const u of prepared.users){
  const row=db.prepare('SELECT email,phone,password_hash,display_name,status FROM users WHERE id=?').get(u.id);
  const contact=db.prepare('SELECT email,phone FROM account_contacts WHERE user_id=?').get(u.id);
  const status=!u.isActive?'suspended':u.mustChangePassword?'pending':'active';
  if(!row||row.email!==u.loginIdentifier||row.phone!==u.loginPhone||row.password_hash!==u.verifier||row.display_name!==u.displayName||row.status!==status||
    !contact||contact.email!==u.contactEmail||contact.phone!==u.contactPhone)throw reconcileConflict();
 }
 const changes=c.targets.map(t=>{
  const grant=plan.grants.find(g=>g.userId===t.userId&&g.companyId===t.companyId);
  if(!grant||!grant.sourceActive||grant.mustChangePassword||!db.prepare('SELECT 1 FROM companies WHERE id=? AND is_active=1').get(t.companyId))throw reconcileConflict();
  const id='native-role-'+nativePlanHash([c.workspaceId,t.userId,t.companyId]),code='native:v1:'+nativePlanHash([c.workspaceId,t.userId,t.companyId]);
  const role=db.prepare('SELECT id,code,is_system FROM roles WHERE id=?').get(id);
  const permissions=db.prepare('SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE rp.role_id=? ORDER BY p.code').all(id).map(p=>p.code);
  if(!role||role.code!==code||role.is_system!==0||nativePlanHash(permissions)!==nativePlanHash(grant.permissions))throw reconcileConflict();
  const bindings=db.prepare('SELECT role_id,granted_by,granted_at FROM user_company_roles WHERE user_id=? AND company_id=? ORDER BY role_id').all(t.userId,t.companyId);
  if(bindings.some(b=>b.role_id!==id))throw reconcileConflict();
  const access=db.prepare('SELECT granted_by,granted_at FROM user_company_access WHERE user_id=? AND company_id=?').get(t.userId,t.companyId)??null;
  return {...t,roleId:id,permissions:grant.permissions,bindings,access,missing:bindings.length===0};
 });
 const generation={audit:db.prepare('SELECT coalesce(max(rowid),0) n FROM audit_log').get()!.n,
   writes:db.prepare('SELECT total_changes() n').get()!.n,dataVersion:db.prepare('PRAGMA data_version').get()!.data_version};
 const targetHash=nativePlanHash({generation,changes});
 return {changes,targetHash,additions:changes.filter(c=>c.missing).length};
}
