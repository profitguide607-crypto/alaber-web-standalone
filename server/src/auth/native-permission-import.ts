import { BadRequestException,ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { nativePermissionPlan,nativePlanHash,NativeSourceScope } from './native-permission-plan';

const bad=()=>new BadRequestException('native_permission_command_invalid');
const conflict=()=>new ConflictException('native_permission_requires_reconciliation');
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);

type Command={protocol:string;workspaceId:string;ownerId:string;identityRequestHash:string;
 definitionManifestHash:string;catalog:string[];requestHash:string;operationId:string;confirmed:true};
function command(body:unknown,workspace:string):Command {
 if(!body||typeof body!=='object'||Array.isArray(body))throw bad();const c=body as Command;
 if(Object.keys(c).sort().join(',')!==['protocol','workspaceId','ownerId','identityRequestHash','definitionManifestHash','catalog','requestHash','operationId','confirmed'].sort().join(',')||
  c.protocol!=='native-permission-import-v1'||c.workspaceId!==workspace||c.confirmed!==true||
  typeof c.ownerId!=='string'||!/^[A-Za-z0-9._:-]{1,160}$/.test(c.ownerId)||!hex(c.identityRequestHash)||!hex(c.definitionManifestHash)||
  !hex(c.requestHash)||c.operationId!=='native-permissions-'+c.requestHash||!Array.isArray(c.catalog)||
  !c.catalog.length||c.catalog.length>500||c.catalog.some(p=>typeof p!=='string'||!/^[a-z][a-z0-9:_-]{0,159}$/.test(p))||
  new Set(c.catalog).size!==c.catalog.length||JSON.stringify(c.catalog)!==JSON.stringify([...c.catalog].sort()))throw bad();
 return c;
}

/** Activates exact imported company-scoped grants, NOT runtime authority. The
 * source owner flag has meaning; names such as 'admin' have NONE. No built-in
 * role is reused, no caller-supplied grant plan is accepted, no stale plan is
 * repaired/upserted and no replay ever restores later revoked privileges.
 */
export function importNativePermissions(db:DatabaseSync,body:unknown,workspace:string) {
 const c=command(body,workspace);db.exec('BEGIN IMMEDIATE');
 try {
  const identity=db.prepare('SELECT owner_user_id,request_hash,source_scopes_json FROM native_identity_imports WHERE workspace_id=?').get(workspace) as
    {owner_user_id:string;request_hash:string;source_scopes_json:string}|undefined;
  const definitions=db.prepare('SELECT owner_user_id,manifest_hash,transfer_id FROM native_definition_imports WHERE workspace_id=?').get(workspace) as
    {owner_user_id:string;manifest_hash:string;transfer_id:string}|undefined;
  if(!identity||!definitions||identity.owner_user_id!==c.ownerId||definitions.owner_user_id!==c.ownerId||
   identity.request_hash!==c.identityRequestHash||definitions.manifest_hash!==c.definitionManifestHash)throw conflict();
  const previous=db.prepare('SELECT * FROM native_permission_imports WHERE workspace_id=? OR operation_id=?').all(workspace,c.operationId) as
    Array<{workspace_id:string;operation_id:string;request_hash:string;receipt_json:string}>;
  if(previous.length){
   if(previous.length!==1||previous[0].workspace_id!==workspace||previous[0].operation_id!==c.operationId||previous[0].request_hash!==c.requestHash)throw conflict();
   // Historical receipt only. Do not recreate roles or access after revocation.
   const result=JSON.parse(previous[0].receipt_json);db.exec('COMMIT');return result;
  }
  const catalog=db.prepare('SELECT code FROM permissions ORDER BY code').all().map(p=>p.code as string);
  if(JSON.stringify(c.catalog)!==JSON.stringify(catalog))throw conflict();
  const chunks=db.prepare('SELECT chunk_base64 FROM native_definition_chunks WHERE workspace_id=? AND transfer_id=? ORDER BY chunk_index').all(workspace,definitions.transfer_id);
  const bytes=Buffer.concat(chunks.map(p=>Buffer.from(p.chunk_base64 as string,'base64')));
  if(createHash('sha256').update(bytes).digest('hex')!==definitions.manifest_hash)throw conflict();
  let definitionData:{companies:Array<{id:string;active:boolean}>},source:NativeSourceScope[];
  try{definitionData=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(bytes));source=JSON.parse(identity.source_scopes_json);}catch{throw conflict();}
  const companies=definitionData.companies.map(p=>p.id).sort();
  const plan=nativePermissionPlan(source,companies,catalog);
  const requestHash=nativePlanHash({protocol:c.protocol,workspaceId:workspace,ownerId:c.ownerId,
    identityRequestHash:c.identityRequestHash,definitionManifestHash:c.definitionManifestHash,plan});
  if(c.requestHash!==requestHash)throw conflict();
  const owner=source.find(s=>s.id===c.ownerId);
  if(!owner?.isWorkspaceOwner||!owner.isActive||owner.mustChangePassword)throw conflict();
  for(const user of source){
   const expected=!user.isActive?'suspended':user.mustChangePassword?'pending':'active';
   if(!db.prepare('SELECT 1 FROM users WHERE id=? AND status=?').get(user.id,expected))throw conflict();
   // A nonempty target needs a deliberate reconciliation path, never union or
   // role-name inference. This also catches grants in an unexpected company.
   if(db.prepare('SELECT 1 FROM user_company_access WHERE user_id=? LIMIT 1').get(user.id)||
      db.prepare('SELECT 1 FROM user_company_roles WHERE user_id=? LIMIT 1').get(user.id))throw conflict();
  }
  for(const company of definitionData.companies){
   if(!db.prepare('SELECT 1 FROM companies WHERE id=? AND is_active=?').get(company.id,Number(company.active)))throw conflict();
  }
  let permissionRows=0,grantedMemberships=0;
  for(const grant of plan.grants){
   // SCOPE-DECISION-SMART-ID-P3: a suspended or pending source user keeps the
   // declared role definition but receives NO live company membership.
   const member=grant.sourceActive&&!grant.mustChangePassword;
   const roleId='native-role-'+nativePlanHash([workspace,grant.userId,grant.companyId]);
   const code='native:v1:'+nativePlanHash([workspace,grant.userId,grant.companyId]);
   const name=grant.workspaceOwner?'مالك المساحة المحلية':(grant.sourceRoles.join(' / ')||'صلاحيات مستخدم محلي').slice(0,240);
   db.prepare('INSERT INTO roles(id,code,name,is_system) VALUES(?,?,?,0)').run(roleId,code,name);
   for(const permission of grant.permissions){
    const row=db.prepare('SELECT id FROM permissions WHERE code=?').get(permission);
    if(!row)throw conflict();db.prepare('INSERT INTO role_permissions(role_id,permission_id) VALUES(?,?)').run(roleId,row.id as string);permissionRows++;
   }
   if(!member)continue;
   db.prepare('INSERT INTO user_company_access(user_id,company_id,granted_by) VALUES(?,?,?)').run(grant.userId,grant.companyId,c.ownerId);
   db.prepare('INSERT INTO user_company_roles(user_id,company_id,role_id,granted_by) VALUES(?,?,?,?)').run(grant.userId,grant.companyId,roleId,c.ownerId);
   grantedMemberships++;
  }
  const result={protocol:c.protocol,workspace_id:workspace,owner_user_id:c.ownerId,operation_id:c.operationId,
    request_hash:c.requestHash,identity_request_hash:c.identityRequestHash,definition_manifest_hash:c.definitionManifestHash,
    imported_scope_count:plan.grants.length,granted_membership_count:grantedMemberships,
    imported_permission_rows:permissionRows,catalog_hash:nativePlanHash(catalog),
    permissions_imported:true,grants_permissions:true,business_data_imported:false,authority_activated:false};
  db.prepare(`INSERT INTO native_permission_imports(workspace_id,owner_user_id,operation_id,request_hash,identity_request_hash,definition_manifest_hash,plan_json,receipt_json)
    VALUES(?,?,?,?,?,?,?,?)`).run(workspace,c.ownerId,c.operationId,c.requestHash,c.identityRequestHash,c.definitionManifestHash,JSON.stringify(plan),JSON.stringify(result));
  db.prepare(`INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json)
    VALUES(?,?,'identity.native_permissions','workspace',?,?)`).run(c.operationId,c.ownerId,workspace,JSON.stringify(result));
  if(db.prepare('PRAGMA foreign_key_check').get())throw conflict();db.exec('COMMIT');return result;
 }catch(error){db.exec('ROLLBACK');if(error instanceof BadRequestException||error instanceof ConflictException)throw error;throw conflict();}
}
