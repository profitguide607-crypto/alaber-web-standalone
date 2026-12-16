import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {setup,company,other,users} from './fixtures/native-permission-http.mjs';
import {identityCommand,definitionManifest,digest} from './fixtures/native-definition-http.mjs';
import planModule from '../dist/auth/native-permission-plan.js';
import {CompanyUsersAdminService} from '../dist/accounting/company-users-admin.service.js';
import {AccountingService} from '../dist/accounting/accounting.service.js';
const {nativePermissionPlan,nativePlanHash}=planModule,owner='definition-owner',staff='original-staff';
async function fixture({source=users()}={}){const h=await setup({source});try{assert.equal((await h.send(h.command)).status,200);return {...h,source};}catch(e){await h.close();throw e;}}
function command(h,permissions=['catalog:write']){
 const source=structuredClone(h.source);source.find(u=>u.id===staff).scopes.find(s=>s.companyId===company).permissions=permissions;
 const identity=identityCommand(source),m=definitionManifest();m.companies.push({...m.companies[0],id:other,code:'PERM-2'});m.identityRequestHash=identity.requestHash;
 const definitionManifestHash=digest(JSON.stringify(m));
 const parsed=JSON.parse(identity.manifestJson).users.map(u=>({id:u.id,isWorkspaceOwner:u.isWorkspaceOwner,isActive:u.isActive,mustChangePassword:u.mustChangePassword,scopes:u.scopes}));
 const plan=nativePermissionPlan(parsed,[company,other].sort(),h.catalog);
 const sourcePermissionHash=nativePlanHash({protocol:'native-permission-import-v1',workspaceId:h.command.workspaceId,ownerId:owner,identityRequestHash:identity.requestHash,definitionManifestHash,plan});
 return {protocol:'native-permission-reconcile-preview-v1',workspaceId:h.command.workspaceId,ownerId:owner,identity,identityRequestHash:identity.requestHash,definitionManifestHash,sourcePermissionHash,
 targets:[{userId:staff,companyId:company}],challenge:randomBytes(32).toString('hex'),policy:'changed-source-permissions-v1',definitionManifest:m};
}
const commit=(c,p)=>({...c,protocol:'native-permission-reconcile-commit-v1',preview:p,confirmed:true});
const snapshot=h=>Object.fromEntries(['users','account_contacts','companies','accounts','warehouses','roles','role_permissions','user_company_access','user_company_roles','native_identity_imports','native_definition_imports','native_permission_imports','native_permission_reconciliations'].map(t=>[t,h.db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]));
const permissions=(h,u=staff,c=company)=>h.db.prepare('SELECT DISTINCT p.code FROM user_company_roles ur JOIN role_permissions rp ON rp.role_id=ur.role_id JOIN permissions p ON p.id=rp.permission_id WHERE ur.user_id=? AND ur.company_id=? ORDER BY p.code').all(u,c).map(r=>r.code);

test('changed source permissions show exact add/remove delta before atomic selected-role swap without identity or original receipt changes',async()=>{
 const h=await fixture();try{
  const c=command(h),before=snapshot(h),p=await h.send(c);assert.equal(p.status,200);assert.deepEqual(snapshot(h),before);
  assert.deepEqual(p.body.scopes[0].permissions_before,['catalog:read']);assert.deepEqual(p.body.scopes[0].permissions_after,['catalog:write']);
  assert.deepEqual(p.body.scopes[0].added,['catalog:write']);assert.deepEqual(p.body.scopes[0].removed,['catalog:read']);
  const r=await h.send(commit(c,p.body));assert.equal(r.status,200);assert.equal(r.body.changed_source_policy,true);assert.equal(r.body.authority_activated,false);
  assert.deepEqual(permissions(h),['catalog:write']);assert.deepEqual(permissions(h,staff,other),['orders:read']);
  const after=snapshot(h);for(const t of ['users','account_contacts','companies','accounts','warehouses','native_identity_imports','native_definition_imports','native_permission_imports'])assert.deepEqual(after[t],before[t]);
  for(const row of before.roles)assert.deepEqual(after.roles.find(r=>r.id===row.id),row);for(const row of before.role_permissions)assert.ok(after.role_permissions.some(r=>r.role_id===row.role_id&&r.permission_id===row.permission_id));
  for(const t of ['orders','sales_invoices','journal_entries','cost_center_access'])assert.equal(h.db.prepare(`SELECT count(*) n FROM ${t}`).get().n,0);
 }finally{await h.close();}
});

test('versioned policy is revocable from existing authorized administration; old restore cannot resurrect superseded privileges',async()=>{
 const h=await fixture();try{
  const c=command(h),p=await h.send(c),r=await h.send(commit(c,p.body));assert.equal(r.status,200);
  const role=r.body.scopes[0].role_code;h.app.get(CompanyUsersAdminService).removeRole(owner,company,staff,role);assert.deepEqual(permissions(h),[]);
  const before=snapshot(h);assert.deepEqual((await h.send(commit(c,p.body))).body,r.body);assert.deepEqual(snapshot(h),before);
  const identity=identityCommand(h.source),legacy={protocol:'native-permission-reconcile-preview-v1',workspaceId:c.workspaceId,ownerId:owner,identity,identityRequestHash:h.command.identityRequestHash,
   definitionManifestHash:h.command.definitionManifestHash,sourcePermissionHash:h.command.requestHash,targets:c.targets,challenge:randomBytes(32).toString('hex')};
  assert.equal((await h.send(legacy)).status,409);assert.deepEqual(permissions(h),[]);
  const fresh=command(h),next=await h.send(fresh);assert.equal(next.status,200);assert.equal((await h.send(commit(fresh,next.body))).status,200);assert.deepEqual(permissions(h),['catalog:write']);
 }finally{await h.close();}
});

for(const invalid of ['changed-credential','changed-alias','owner-promotion','new-user','changed-definition','unknown-permission','changed-catalog','foreign-role','modified-private-role','new-company','suspended-target','proof','delta','changed-target','duplicate-target']){
 test(`changed-source policy ${invalid} cannot modify the target`,async()=>{
  const h=await fixture();try{
   const c=command(h);let body=c;
   if(['proof','delta','changed-target'].includes(invalid)){
    const p=await h.send(c);assert.equal(p.status,200);body=commit(c,p.body);
    if(invalid==='proof')p.body.proof='a'.repeat(64);if(invalid==='delta')p.body.scopes[0].removed=[];
    if(invalid==='changed-target')h.db.prepare('UPDATE companies SET name_en=name_en WHERE id=?').run(company);
   }else if(invalid==='changed-definition'){c.definitionManifest.companies[0].nameEn='Renamed';c.definitionManifestHash=digest(JSON.stringify(c.definitionManifest));}
   else if(invalid==='unknown-permission'){c.sourcePermissionHash='a'.repeat(64);const data=JSON.parse(c.identity.manifestJson);data.users.find(u=>u.id===staff).scopes[0].permissions=['unknown:permission'];c.identity.manifestJson=JSON.stringify(data);c.identity.requestHash=digest(c.identity.manifestJson);c.identity.operationId='native-identity-'+c.identity.requestHash;c.identityRequestHash=c.identity.requestHash;}
   else if(invalid==='changed-catalog')h.db.prepare("INSERT INTO permissions(id,code,description) VALUES('policy-probe','future:permission','Metadata probe')").run();
   else if(invalid==='foreign-role')h.db.prepare("INSERT INTO user_company_roles(user_id,company_id,role_id,granted_by) VALUES(?,?,'role-customer',?)").run(staff,company,owner);
   else if(invalid==='modified-private-role')h.db.prepare("DELETE FROM role_permissions WHERE role_id IN(SELECT role_id FROM user_company_roles WHERE user_id=? AND company_id=?)").run(staff,company);
   else if(invalid==='new-company')c.targets[0].companyId='company-1';
   else if(invalid==='suspended-target')h.db.prepare("UPDATE users SET status='suspended' WHERE id=?").run(staff);
   else if(invalid==='duplicate-target')c.targets.push({...c.targets[0]});
   else{
    const data=JSON.parse(c.identity.manifestJson),user=data.users.find(u=>u.id===staff);
    if(invalid==='changed-credential')user.credential=user.credential.replace('HCj0','ACj0');
    if(invalid==='changed-alias')user.loginIdentifier='changed-alias';
    if(invalid==='owner-promotion')user.isWorkspaceOwner=true;
    if(invalid==='new-user')data.users.push({...user,id:'another-user',loginIdentifier:'another-user'});
    c.identity.manifestJson=JSON.stringify(data);c.identity.requestHash=digest(c.identity.manifestJson);c.identity.operationId='native-identity-'+c.identity.requestHash;c.identityRequestHash=c.identity.requestHash;
   }
   const before=snapshot(h);assert.ok([400,409].includes((await h.send(body)).status));assert.deepEqual(snapshot(h),before);
  }finally{await h.close();}
 });
}

test('permission removals may leave zero permissions but cannot remove the last effective manager',async()=>{
 const source=users();source[0].scopes[0].permissions=['companies:manage','users:manage'];const h=await fixture({source});try{
  const ownerRole=h.db.prepare('SELECT r.code FROM user_company_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=? AND ur.company_id=?').get(owner,company).code;
  h.app.get(CompanyUsersAdminService).removeRole(owner,company,owner,ownerRole);
  const c=command(h,[]),p=await h.send(c);assert.equal(p.status,200);const before=snapshot(h);assert.equal((await h.send(commit(c,p.body))).status,409);assert.deepEqual(snapshot(h),before);
 }finally{await h.close();}
});

test('policy audit failure rolls back new role, permission rows, selected binding swap and receipt',async()=>{
 const h=await fixture();try{
  const c=command(h),p=await h.send(c);assert.equal(p.status,200);
  h.db.exec("CREATE TRIGGER policy_audit_fail BEFORE INSERT ON audit_log WHEN NEW.action='identity.native_permission_reconciliation' BEGIN SELECT RAISE(ABORT,'policy-metadata-only-failure'); END;");
  const before=snapshot(h);assert.equal((await h.send(commit(c,p.body))).status,409);assert.deepEqual(snapshot(h),before);
  h.db.exec('DROP TRIGGER policy_audit_fail');const fresh=command(h),next=await h.send(fresh);assert.equal((await h.send(commit(fresh,next.body))).status,200);
 }finally{await h.close();}
});

test('multiple explicit policy changes preserve old versions and show new current-state deltas',async()=>{
 const h=await fixture();try{
  for(const values of [['catalog:write'],['catalog:read','catalog:write'],[]]){const c=command(h,values),p=await h.send(c);assert.equal(p.status,200);assert.equal((await h.send(commit(c,p.body))).status,200);assert.deepEqual(permissions(h),values);}
  assert.equal(h.db.prepare('SELECT count(*) n FROM native_permission_reconciliations').get().n,3);h.app.get(AccountingService).assertCompanyPermission(owner,company,'users:manage');
 }finally{await h.close();}
});

// Recompute EVERY dependent proof so these rejections exercise immutable source
// boundaries, not merely an inconsistent upstream checksum.
function reproof(h,c){
 c.identity.requestHash=digest(c.identity.manifestJson);
 c.identity.operationId='native-identity-'+c.identity.requestHash;
 c.identityRequestHash=c.identity.requestHash;
 c.definitionManifest.identityRequestHash=c.identityRequestHash;
 c.definitionManifestHash=digest(JSON.stringify(c.definitionManifest));
 const source=JSON.parse(c.identity.manifestJson).users.map(u=>({id:u.id,isWorkspaceOwner:u.isWorkspaceOwner,isActive:u.isActive,mustChangePassword:u.mustChangePassword,scopes:u.scopes}));
 const plan=nativePermissionPlan(source,c.definitionManifest.companies.map(v=>v.id).sort(),h.catalog);
 c.sourcePermissionHash=nativePlanHash({protocol:'native-permission-import-v1',workspaceId:c.workspaceId,ownerId:c.ownerId,identityRequestHash:c.identityRequestHash,definitionManifestHash:c.definitionManifestHash,plan});
}
for(const kind of ['credential','login-alias','owner-flag','display-name','contact-phone','new-user','company-definition']){
 test(`fully rehashed changed ${kind} cannot be disguised as a permission-only delta`,async()=>{
  const h=await fixture();try{
   const c=command(h),source=JSON.parse(c.identity.manifestJson),u=source.users.find(v=>v.id===staff);
   if(kind==='credential')u.credential=u.credential.replace('HCj0','ACj0');
   if(kind==='login-alias')u.loginIdentifier='original-staff-renamed';
   if(kind==='owner-flag')u.isWorkspaceOwner=true;
   if(kind==='display-name')u.displayName='Changed staff name';
   if(kind==='contact-phone')u.contactPhone='+962791112222';
   if(kind==='new-user')source.users.push({...u,id:'new-unimported-user',loginIdentifier:'new-unimported-alias'});
   if(kind==='company-definition')c.definitionManifest.companies[0].nameEn='Changed company definition';
   c.identity.manifestJson=JSON.stringify(source);reproof(h,c);
   assert.equal(digest(c.identity.manifestJson),c.identityRequestHash);
   assert.equal(digest(JSON.stringify(c.definitionManifest)),c.definitionManifestHash);
   const before=snapshot(h),result=await h.send(c);
   assert.equal(result.status,409);assert.deepEqual(snapshot(h),before);
  }finally{await h.close();}
 });
}
