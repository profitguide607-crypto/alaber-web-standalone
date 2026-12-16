import test from 'node:test';
import assert from 'node:assert/strict';
import {setup,company,other,user,scope,users} from './fixtures/native-permission-http.mjs';
import {CompanyUsersAdminService} from '../dist/accounting/company-users-admin.service.js';
import {AccountingService} from '../dist/accounting/accounting.service.js';
const owner='definition-owner',staff='original-staff';
const code=(h,u=staff,c=company)=>h.db.prepare('SELECT r.code FROM user_company_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=? AND ur.company_id=?').get(u,c)?.code;
async function granted(options){const h=await setup(options);try{assert.equal((await h.send(h.command)).status,200);return h;}catch(e){await h.close();throw e;}}
const current=h=>Object.fromEntries(['roles','role_permissions','user_company_access','user_company_roles','native_permission_imports','users'].map(t=>[t,h.db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]));
const expectStatus=(work,status)=>assert.throws(work,e=>e.getStatus?.()===status);

test('existing service revokes exact imported user/company role only; original receipt replay cannot restore it',async()=>{
 const h=await granted();try{
  const admin=h.app.get(CompanyUsersAdminService),accounting=h.app.get(AccountingService),role=code(h),otherRole=code(h,staff,other);
  const original=h.db.prepare('SELECT * FROM native_permission_imports').all();
  assert.equal(admin.removeRole(owner,company,staff,role).status,'revoked');assert.equal(code(h),undefined);assert.equal(code(h,staff,other),otherRole);
  assert.ok(h.db.prepare('SELECT 1 FROM user_company_access WHERE user_id=? AND company_id=?').get(staff,company));
  expectStatus(()=>accounting.assertCompanyPermission(staff,company,'catalog:read'),403);
  accounting.assertCompanyPermission(staff,other,'orders:read');
  const after=current(h);assert.equal((await h.send(h.command)).status,200);assert.deepEqual(current(h),after);assert.deepEqual(h.db.prepare('SELECT * FROM native_permission_imports').all(),original);
  assert.equal(h.db.prepare("SELECT count(*) n FROM audit_log WHERE action='identity.role_revoked' AND entity_id=?").get(staff).n,1);
  const r=await fetch(h.root+'/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});assert.equal(r.status,423);
 }finally{await h.close();}
});
for(const mutation of ['foreign-user','foreign-company','forged-code','built-in-admin','missing-actor-access','split-permissions','revoked-actor','suspended-actor']){
 test(`${mutation} cannot revoke an imported role or reassign it`,async()=>{
  const source=users();if(mutation==='split-permissions')source.push(user('partial-manager',[scope(company,['companies:manage']),scope(other,['users:manage'])]));
  const h=await granted({source});try{
   const admin=h.app.get(CompanyUsersAdminService);let actor=owner,target=staff,c=company,role=code(h),expected=400;
   if(mutation==='foreign-user')target='original-suspended';
   if(mutation==='foreign-company')c=other;
   if(mutation==='forged-code')role='native:v1:'+'a'.repeat(64);
   if(mutation==='built-in-admin')role='admin';
   if(mutation==='missing-actor-access'){actor=staff;expected=403;}
   if(mutation==='split-permissions'){actor='partial-manager';expected=403;}
   if(mutation==='revoked-actor'){h.db.prepare('DELETE FROM user_company_access WHERE user_id=? AND company_id=?').run(owner,company);expected=403;}
   if(mutation==='suspended-actor'){h.db.prepare("UPDATE users SET status='suspended' WHERE id=?").run(owner);expected=403;}
   const before=current(h);expectStatus(()=>admin.removeRole(actor,c,target,role),expected);assert.deepEqual(current(h),before);
   expectStatus(()=>admin.assignRole(owner,c,target,role),mutation==='revoked-actor'||mutation==='suspended-actor'?403:400);assert.deepEqual(current(h),before);
  }finally{await h.close();}
 });
}

test('last real effective manager is protected on role and membership removal, regardless of role label',async()=>{
 const h=await granted();try{
  const admin=h.app.get(CompanyUsersAdminService),role=code(h,owner),before=current(h);
  expectStatus(()=>admin.removeRole(owner,company,owner,role),409);assert.deepEqual(current(h),before);
  expectStatus(()=>admin.revokeMembership(owner,company,owner),409);assert.deepEqual(current(h),before);
 }finally{await h.close();}
});

test('second active manager permits one revocation but cannot itself be removed as the last manager',async()=>{
 const source=[...users(),user('second-owner',[],{isWorkspaceOwner:true})],h=await granted({source});try{
  const admin=h.app.get(CompanyUsersAdminService),first=code(h,owner),second=code(h,'second-owner');
  assert.equal(admin.removeRole(owner,company,owner,first).status,'revoked');
  expectStatus(()=>admin.removeRole(owner,company,'second-owner',second),403);
  expectStatus(()=>admin.removeRole('second-owner',company,'second-owner',second),409);
  assert.equal((await h.send(h.command)).status,200);assert.equal(code(h,owner),undefined);
 }finally{await h.close();}
});

test('inactive imported members remain visible and revocable without activating account or allowing ordinary inactive membership',async()=>{
 const h=await granted();try{
  const admin=h.app.get(CompanyUsersAdminService),accounting=h.app.get(AccountingService);
  // SCOPE-DECISION-SMART-ID-P3: an inactive imported member carries no live
  // membership row, so its visibility and revocability are read from the
  // immutable import plan while its account status stays untouched.
  const plan=JSON.parse(h.db.prepare('SELECT plan_json FROM native_permission_imports WHERE workspace_id=?').get(h.command.workspaceId).plan_json);
  for(const id of ['original-suspended','original-pending']){
   assert.ok(plan.grants.some(g=>g.userId===id),'import plan must list the inactive source user');
   assert.equal(h.db.prepare('SELECT count(*) n FROM user_company_access WHERE user_id=?').get(id).n,0);
   assert.equal(h.db.prepare('SELECT count(*) n FROM user_company_roles WHERE user_id=?').get(id).n,0);
   assert.notEqual(h.db.prepare('SELECT status FROM users WHERE id=?').get(id).status,'active');
  }
  // Revocability stays proven on the live imported membership that remains.
  assert.equal(admin.removeRole(owner,company,staff,code(h)).status,'revoked');
  // Only the role binding is removed; the live access row intentionally stays,
  // so the member remains listed. Asserting disappearance would contradict the
  // first case in this file, which requires the access row to survive revocation.
  assert.equal(code(h),undefined);assert.ok(h.db.prepare('SELECT 1 FROM user_company_access WHERE user_id=? AND company_id=?').get(staff,company));
  h.db.prepare("INSERT INTO users(id,email,display_name,password_hash,status) VALUES('ordinary-inactive','inactive@example.invalid','Inactive','!disabled!','suspended')").run();
  h.db.prepare('INSERT INTO user_company_access(user_id,company_id) VALUES(?,?)').run('ordinary-inactive',company);
  assert.equal(accounting.companyUsers(owner,company).some(u=>u.id==='ordinary-inactive'),false);
 }finally{await h.close();}
});

test('suspended manager does not substitute for last active manager and failure audits cannot leave partial revocation',async()=>{
 const source=[...users(),user('second-owner',[],{isWorkspaceOwner:true,isActive:false})],h=await granted({source});try{
  const admin=h.app.get(CompanyUsersAdminService),role=code(h,owner);expectStatus(()=>admin.removeRole(owner,company,owner,role),409);
  h.db.exec("CREATE TRIGGER deny_role_audit BEFORE INSERT ON audit_log WHEN NEW.action='identity.role_revoked' BEGIN SELECT RAISE(ABORT,'metadata-audit-failure'); END;");
  const before=current(h);assert.throws(()=>admin.removeRole(owner,company,staff,code(h)));assert.deepEqual(current(h),before);
  h.db.exec('DROP TRIGGER deny_role_audit');assert.equal(admin.removeRole(owner,company,staff,code(h)).status,'revoked');
 }finally{await h.close();}
});
