import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {setup,company,users} from './fixtures/native-permission-http.mjs';
import {identityCommand} from './fixtures/native-definition-http.mjs';
import {CompanyUsersAdminService} from '../dist/accounting/company-users-admin.service.js';
const nativeRoles=h=>h.db.prepare("SELECT count(*) n FROM roles WHERE code LIKE 'native:v1:%'").get().n;

test('permission import refuses a suspended owner and leaves no partial authority',async()=>{
 const h=await setup();try{
  h.db.prepare("UPDATE users SET status='suspended' WHERE id=?").run(h.command.ownerId);
  const r=await h.send(h.command);
  assert.equal(r.status,409);
  assert.equal(h.db.prepare('SELECT count(*) n FROM native_permission_imports').get().n,0);
  assert.equal(nativeRoles(h),0);
 }finally{await h.close();}
});

test('replayed permission import never restores revoked grants',async()=>{
 const h=await setup();try{
  assert.equal((await h.send(h.command)).status,200);
  h.db.exec('DELETE FROM user_company_roles');h.db.exec('DELETE FROM user_company_access');
  const again=await h.send(h.command);
  assert.equal(again.status,200);
  assert.equal(h.db.prepare('SELECT count(*) n FROM user_company_roles').get().n,0);
  assert.equal(h.db.prepare('SELECT count(*) n FROM user_company_access').get().n,0);
 }finally{await h.close();}
});

test('replayed reconcile commit returns the original receipt without a second audit entry',async()=>{
 const h=await setup();try{
  assert.equal((await h.send(h.command)).status,200);
  const staff='original-staff';
  const role=h.db.prepare('SELECT r.code FROM user_company_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=? AND ur.company_id=?').get(staff,company).code;
  h.app.get(CompanyUsersAdminService).removeRole(h.command.ownerId,company,staff,role);
  const base={protocol:'native-permission-reconcile-preview-v1',workspaceId:h.command.workspaceId,ownerId:h.command.ownerId,
   identity:identityCommand(users()),identityRequestHash:h.command.identityRequestHash,
   definitionManifestHash:h.command.definitionManifestHash,sourcePermissionHash:h.command.requestHash,
   targets:[{userId:staff,companyId:company}],challenge:randomBytes(32).toString('hex')};
  const p=await h.send(base);assert.equal(p.status,200);
  const cmd={...base,protocol:'native-permission-reconcile-commit-v1',preview:p.body,confirmed:true};
  const first=await h.send(cmd);assert.equal(first.status,200);
  const audit=()=>h.db.prepare("SELECT count(*) n FROM audit_log WHERE action='identity.native_permission_reconciliation'").get().n;
  const n=audit();
  const second=await h.send(cmd);assert.equal(second.status,200);
  assert.deepEqual(second.body,first.body);assert.equal(audit(),n);
 }finally{await h.close();}
});

test('suspended source user receives zero live membership rows but stays in the import receipt',async()=>{
 const h=await setup();try{
  const r=await h.send(h.command);assert.equal(r.status,200);
  const rows=id=>({...h.db.prepare(`SELECT (SELECT count(*) FROM user_company_access WHERE user_id=?) AS access,
    (SELECT count(*) FROM user_company_roles WHERE user_id=?) AS roles`).get(id,id)});
  assert.deepEqual(rows('original-suspended'),{access:0,roles:0});
  assert.deepEqual(rows('original-pending'),{access:0,roles:0});
  assert.deepEqual(rows('original-staff'),{access:2,roles:2});
  assert.equal(h.db.prepare('SELECT count(*) n FROM native_permission_imports').get().n,1);
  const plan=JSON.parse(h.db.prepare('SELECT plan_json FROM native_permission_imports').get().plan_json);
  assert.ok(plan.grants.some(g=>g.userId==='original-suspended'&&g.sourceActive===false));
 }finally{await h.close();}
});
