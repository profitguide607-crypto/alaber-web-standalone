import { currentNativeDefinitionManifest } from './native-definition-reconcile-storage';
import type { DatabaseSync } from 'node:sqlite';
import { prepareNativeIdentity } from './native-identity-manifest';
import { nativePermissionPlan,nativePlanHash,NativePermissionPlan } from './native-permission-plan';
import { nativeCompanyRoles } from '../accounting/native-company-role';
import { reconcileConflict,ReconcileInput } from './native-permission-reconcile-state';

/** Changing a SOURCE permission set does not authorize changing canonical
 * identities, credentials, source-owner flags, catalogs or business definitions.
 */
export function nativeChangedPermissionState(db:DatabaseSync,c:ReconcileInput&{definitionManifest?:unknown}){
 const original=db.prepare('SELECT * FROM native_permission_imports WHERE workspace_id=?').get(c.workspaceId);
 const identity=db.prepare('SELECT source_scopes_json FROM native_identity_imports WHERE workspace_id=?').get(c.workspaceId);
 const definitions=db.prepare('SELECT transfer_id,manifest_hash FROM native_definition_imports WHERE workspace_id=?').get(c.workspaceId);
 if(!original||!identity||!definitions||original.owner_user_id!==c.ownerId)throw reconcileConflict();
 const input=prepareNativeIdentity(c.identity,c.workspaceId),source=JSON.parse(identity.source_scopes_json as string) as Array<{id:string;isWorkspaceOwner:boolean}>;
 if(input.requestHash!==c.identityRequestHash||input.manifest.ownerId!==c.ownerId||input.users.length!==source.length)throw reconcileConflict();
 for(const u of input.users){
  const previous=source.find(p=>p.id===u.id),row=db.prepare('SELECT email,phone,password_hash,display_name,status FROM users WHERE id=?').get(u.id);
  const contact=db.prepare('SELECT email,phone FROM account_contacts WHERE user_id=?').get(u.id);
  if(!previous||previous.isWorkspaceOwner!==u.isWorkspaceOwner||!row||row.email!==u.loginIdentifier||row.phone!==u.loginPhone||row.password_hash!==u.verifier||
    row.display_name!==u.displayName||row.status!==(!u.isActive?'suspended':u.mustChangePassword?'pending':'active')||!contact||contact.email!==u.contactEmail||contact.phone!==u.contactPhone)throw reconcileConflict();
 }
 const frozen=currentNativeDefinitionManifest(db,c.workspaceId),desired=c.definitionManifest as Record<string,unknown>;
 if(!desired||nativePlanHash(desired)!==c.definitionManifestHash||desired.identityRequestHash!==c.identityRequestHash||desired.workspaceId!==c.workspaceId||desired.ownerId!==c.ownerId)throw reconcileConflict();
 const stable=(v:Record<string,unknown>)=>{const {identityRequestHash,...rest}=v;void identityRequestHash;return rest;};
 if(nativePlanHash(stable(frozen))!==nativePlanHash(stable(desired)))throw reconcileConflict();
 const oldPlan=JSON.parse(original.plan_json as string) as NativePermissionPlan;
 const catalog=db.prepare('SELECT code FROM permissions ORDER BY code').all().map(p=>p.code as string);
 if(nativePlanHash(catalog)!==nativePlanHash(oldPlan.catalog))throw reconcileConflict();
 const plan=nativePermissionPlan(JSON.parse(input.sourceScopes),oldPlan.companies,catalog);
 const desiredHash=nativePlanHash({protocol:'native-permission-import-v1',workspaceId:c.workspaceId,ownerId:c.ownerId,
   identityRequestHash:c.identityRequestHash,definitionManifestHash:c.definitionManifestHash,plan});
 if(desiredHash!==c.sourcePermissionHash)throw reconcileConflict();
 const changes=c.targets.map(t=>{
  const grant=plan.grants.find(g=>g.userId===t.userId&&g.companyId===t.companyId);
  if(!grant||!grant.sourceActive||grant.mustChangePassword||!db.prepare('SELECT 1 FROM companies WHERE id=? AND is_active=1').get(t.companyId))throw reconcileConflict();
  const known=nativeCompanyRoles(db,t.companyId),bindings=db.prepare('SELECT ur.role_id,ur.granted_by,ur.granted_at,r.code,r.is_system FROM user_company_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=? AND ur.company_id=? ORDER BY ur.role_id').all(t.userId,t.companyId);
  const before=new Set<string>();
  for(const b of bindings){
   const proof=known.get(b.code as string);if(!proof||proof.workspaceId!==c.workspaceId||proof.userId!==t.userId||proof.id!==b.role_id||b.is_system!==0)throw reconcileConflict();
   const expected=b.code===('native:v1:'+nativePlanHash([c.workspaceId,t.userId,t.companyId]))?oldPlan.grants.find(g=>g.userId===t.userId&&g.companyId===t.companyId)?.permissions:proof.permissions;
   const current=db.prepare('SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE rp.role_id=? ORDER BY p.code').all(b.role_id as string).map(p=>p.code as string);
   if(!expected||nativePlanHash(current)!==nativePlanHash(expected))throw reconcileConflict();for(const p of current)before.add(p);
  }
  const permissions=grant.permissions,beforeList=[...before].sort(),hash=nativePlanHash([c.workspaceId,t.userId,t.companyId,permissions]);
  const id='native-policy-'+hash,code='native:v2:'+hash,existing=db.prepare('SELECT id,code,is_system FROM roles WHERE id=? OR code=?').all(id,code);
  if(existing.length){
   const values=db.prepare('SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE rp.role_id=? ORDER BY p.code').all(id).map(p=>p.code as string);
   if(existing.length!==1||existing[0].id!==id||existing[0].code!==code||existing[0].is_system!==0||nativePlanHash(values)!==nativePlanHash(permissions))throw reconcileConflict();
  }
  const access=db.prepare('SELECT granted_by,granted_at FROM user_company_access WHERE user_id=? AND company_id=?').get(t.userId,t.companyId)??null;
  return {...t,roleId:id,roleCode:code,roleExists:existing.length===1,permissions,before:beforeList,added:permissions.filter(p=>!before.has(p)),removed:beforeList.filter(p=>!permissions.includes(p)),
   bindings,access,missing:bindings.length===0,changed:nativePlanHash(beforeList)!==nativePlanHash(permissions)};
 });
 const generation={audit:db.prepare('SELECT coalesce(max(rowid),0) n FROM audit_log').get()!.n,writes:db.prepare('SELECT total_changes() n').get()!.n,dataVersion:db.prepare('PRAGMA data_version').get()!.data_version};
 return {changes,targetHash:nativePlanHash({generation,changes}),additions:changes.filter(t=>t.changed).length};
}
