import test from 'node:test';
import assert from 'node:assert/strict';
import {workspace,digest} from './fixtures/native-definition-http.mjs';
import permissionPlan from '../dist/auth/native-permission-plan.js';
import { AuthService } from '../dist/auth/auth.service.js';
const {nativePermissionPlan,nativePlanHash}=permissionPlan;
// Identity/permission metadata only: never generate business transactions.
import {setup,company,other,scope} from './fixtures/native-permission-http.mjs';
const rows=(db,t)=>db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all();
const tables=['roles','role_permissions','user_company_access','user_company_roles','native_permission_imports','users','account_contacts','companies','accounts','warehouses','audit_log'];
const snapshot=db=>Object.fromEntries(tables.map(t=>[t,rows(db,t)]));

test('sealed permission reconciliation preserves exact company sets, isolates role labels, and keeps suspended users and all business endpoints blocked',async()=>{
 const h=await setup();try{
  const result=await h.send(h.command);assert.equal(result.status,200);assert.equal(result.body.grants_permissions,true);
  assert.equal(result.body.authority_activated,false);assert.equal(result.body.business_data_imported,false);
  assert.equal(result.body.imported_scope_count,6);assert.equal(result.body.imported_permission_rows,h.catalog.length*2+4);
  // R76 contract: planned source scopes (6) and actually granted live memberships
  // (4 = owner x2 companies + active staff x2 companies) are separate fields.
  assert.equal(result.body.granted_membership_count,4);
  assert.equal(h.db.prepare('SELECT count(*) n FROM user_company_access').get().n,result.body.granted_membership_count);
  // SCOPE-DECISION-SMART-ID-P3: the receipt still counts all 6 planned source
  // scopes, but only the 4 active scopes may carry live company membership.
  const membership=(id,c)=>({...h.db.prepare(`SELECT (SELECT count(*) FROM user_company_access WHERE user_id=? AND company_id=?) AS access,
    (SELECT count(*) FROM user_company_roles WHERE user_id=? AND company_id=?) AS roles`).get(id,c,id,c)});
  for(const id of ['original-suspended','original-pending'])assert.deepEqual(membership(id,company),{access:0,roles:0});
  assert.deepEqual(membership('original-staff',company),{access:1,roles:1});
  const permissions=(u,c)=>h.db.prepare(`SELECT p.code FROM user_company_roles u JOIN role_permissions rp ON rp.role_id=u.role_id JOIN permissions p ON p.id=rp.permission_id WHERE u.user_id=? AND u.company_id=? ORDER BY p.code`).all(u,c).map(p=>p.code);
  assert.deepEqual(permissions('definition-owner',company),h.catalog);assert.deepEqual(permissions('definition-owner',other),h.catalog);
  assert.deepEqual(permissions('original-staff',company),['catalog:read']);assert.deepEqual(permissions('original-staff',other),['orders:read']);
  assert.deepEqual(permissions('original-staff','company-1'),[]);
  const auth=h.app.get(AuthService),profile=auth.profile('original-staff');
  assert.equal(profile.companyRoles.length,2);assert.ok(profile.companyRoles.every(s=>s.roles.every(r=>r.startsWith('native:v1:'))));
  for(const id of ['original-suspended','original-pending'])assert.throws(()=>auth.profile(id));
  assert.deepEqual(h.db.prepare('SELECT DISTINCT role_id FROM user_company_roles WHERE user_id=?').all('original-staff').length,2);
  for(const path of ['auth/login','sync/push']){const r=await fetch(h.root+'/v1/'+path,{method:'POST',headers:{'content-type':'application/json'},body:'{}'});assert.equal(r.status,423);}
  for(const table of ['orders','sales_invoices','journal_entries','inventory_movements'])assert.equal(h.db.prepare(`SELECT count(*) n FROM ${table}`).get().n,0);
  assert.deepEqual(h.db.prepare('PRAGMA foreign_key_check').all(),[]);
  assert.throws(()=>h.db.exec("UPDATE native_permission_imports SET request_hash='x'"),/immutable/);
  assert.throws(()=>h.db.exec('DELETE FROM native_permission_imports'),/immutable/);
 }finally{await h.close();}
});

test('lost acknowledgment replay is write-free and never restores revoked permissions',async()=>{
 const h=await setup();try{
  const first=await h.send(h.command);assert.equal(first.status,200);const before=snapshot(h.db);
  assert.deepEqual((await h.send(h.command)).body,first.body);assert.deepEqual(snapshot(h.db),before);
  h.db.prepare('DELETE FROM user_company_roles WHERE user_id=? AND company_id=?').run('original-staff',company);
  h.db.prepare('DELETE FROM user_company_access WHERE user_id=? AND company_id=?').run('original-staff',company);
  const revoked=snapshot(h.db);assert.deepEqual((await h.send(h.command)).body,first.body);assert.deepEqual(snapshot(h.db),revoked);
 }finally{await h.close();}
});

test('catalog growth never broadens historical owners or silently creates a second permission plan',async()=>{
 const h=await setup();try{
  const first=await h.send(h.command);assert.equal(first.status,200);
  h.db.prepare("INSERT INTO permissions(id,code,description) VALUES('metadata-new-code','future:permission','Metadata policy probe')").run();
  const before=snapshot(h.db),catalog=[...h.catalog,'future:permission'].sort();
  const source=JSON.parse(h.db.prepare('SELECT source_scopes_json FROM native_identity_imports WHERE workspace_id=?').get(workspace).source_scopes_json);
  const plan=nativePermissionPlan(source,h.plan.companies,catalog);
  const {protocol,workspaceId,ownerId,identityRequestHash,definitionManifestHash}=h.command;
  const requestHash=nativePlanHash({protocol,workspaceId,ownerId,identityRequestHash,definitionManifestHash,plan});
  const c={...h.command,catalog,requestHash,operationId:'native-permissions-'+requestHash};
  assert.equal((await h.send(c)).status,409);assert.deepEqual((await h.send(h.command)).body,first.body);assert.deepEqual(snapshot(h.db),before);
 }finally{await h.close();}
});

test('audit failure atomically rolls back private roles, access, grants and receipt; retry succeeds',async()=>{
 const h=await setup();try{
  h.db.exec(`CREATE TRIGGER fail_permissions BEFORE INSERT ON audit_log WHEN NEW.action='identity.native_permissions' BEGIN SELECT RAISE(ABORT,'private-metadata-probe'); END;`);
  const before=snapshot(h.db);const r=await h.send(h.command);assert.equal(r.status,409);assert.equal(JSON.stringify(r).includes('private-metadata-probe'),false);assert.deepEqual(snapshot(h.db),before);
  h.db.exec('DROP TRIGGER fail_permissions');assert.equal((await h.send(h.command)).status,200);
 }finally{await h.close();}
});
for(const mutation of ['catalog','identity','definitions','hash','owner','confirmed','plan-injection','workspace','existing-grant','user-status','company-status','missing-definitions']){
 test(`permission ${mutation} rejects without modifying identity or authority metadata`,async()=>{
  const h=await setup({definitions:mutation!=='missing-definitions'});try{
   const c=structuredClone(h.command);
   switch(mutation){
    case 'catalog':c.catalog.push('unknown:privilege');c.catalog.sort();break;
    case 'identity':c.identityRequestHash='a'.repeat(64);break;
    case 'definitions':c.definitionManifestHash='b'.repeat(64);break;
    case 'hash':c.requestHash=digest('unapproved');c.operationId='native-permissions-'+c.requestHash;break;
    case 'owner':c.ownerId='original-staff';break;
    case 'confirmed':c.confirmed=false;break;
    case 'workspace':c.workspaceId='a'.repeat(64);break;
    case 'plan-injection':c.plan=h.plan;break;
    case 'existing-grant':h.db.prepare('INSERT INTO user_company_access(user_id,company_id,granted_by) VALUES(?,?,?)').run('original-staff','company-1','definition-owner');break;
    case 'user-status':h.db.prepare("UPDATE users SET status='active' WHERE id='original-suspended'").run();break;
    case 'company-status':h.db.prepare('UPDATE companies SET is_active=0 WHERE id=?').run(company);break;
   }
   const before=snapshot(h.db);assert.ok([400,409].includes((await h.send(c)).status));assert.deepEqual(snapshot(h.db),before);
  }finally{await h.close();}
 });
}

test('unknown persisted source permissions are not silently discarded or aliased',()=>{
 const source=[{id:'metadata-user',isWorkspaceOwner:false,isActive:true,mustChangePassword:false,scopes:[scope(company,['unknown:privilege'])]}];
 assert.throws(()=>nativePermissionPlan(source,[company],['catalog:read']));
});

test('identical admin labels do not broaden a regular source user, including empty sets',()=>{
 const source=[{id:'metadata-user',isWorkspaceOwner:false,isActive:true,mustChangePassword:false,scopes:[scope(company,[])]}];
 const plan=nativePermissionPlan(source,[company],['catalog:read']);assert.deepEqual(plan.grants[0].permissions,[]);assert.equal(plan.grants[0].workspaceOwner,false);
});
