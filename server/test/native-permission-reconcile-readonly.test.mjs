import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {setup,company,other} from './fixtures/native-permission-http.mjs';
import {identityCommand} from './fixtures/native-definition-http.mjs';
import {CompanyUsersAdminService} from '../dist/accounting/company-users-admin.service.js';
const owner='definition-owner',staff='original-staff';
async function fixture(){const h=await setup();try{
 assert.equal((await h.send(h.command)).status,200);
 const role=h.db.prepare('SELECT r.code FROM user_company_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=? AND ur.company_id=?').get(staff,company).code;
 h.app.get(CompanyUsersAdminService).removeRole(owner,company,staff,role);
 const base={protocol:'native-permission-reconcile-preview-v1',workspaceId:h.command.workspaceId,ownerId:owner,
  identity:identityCommand((await import('./fixtures/native-permission-http.mjs')).users()),identityRequestHash:h.command.identityRequestHash,
  definitionManifestHash:h.command.definitionManifestHash,sourcePermissionHash:h.command.requestHash,targets:[{userId:staff,companyId:company}],challenge:randomBytes(32).toString('hex')};
 return {...h,base,role};
}catch(e){await h.close();throw e;}}
const snapshot=h=>Object.fromEntries(['users','account_contacts','roles','role_permissions','user_company_access','user_company_roles','native_identity_imports','native_definition_imports','native_permission_imports','native_permission_reconciliations'].map(t=>[t,h.db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]));
async function preview(h){const r=await h.send(h.base);assert.equal(r.status,200);return r.body;}
const commit=(h,p)=>({...h.base,protocol:'native-permission-reconcile-commit-v1',preview:p,confirmed:true});

test('read-only sealed preview followed by independent CAS restores only selected original binding on nonempty canonical target',async()=>{
 const h=await fixture();try{
  const before=snapshot(h),changes=h.db.prepare('SELECT total_changes() n').get().n,p=await preview(h);assert.deepEqual(snapshot(h),before);assert.equal(h.db.prepare('SELECT total_changes() n').get().n,changes);assert.equal(p.restored_scope_count,1);
  const result=await h.send(commit(h,p));assert.equal(result.status,200);assert.equal(result.body.permissions_reconciled,true);assert.equal(result.body.authority_activated,false);assert.equal(result.body.restored_scope_count,1);
  assert.ok(h.db.prepare('SELECT 1 FROM user_company_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=? AND ur.company_id=? AND r.code=?').get(staff,company,h.role));
  for(const t of ['users','account_contacts','roles','role_permissions','native_identity_imports','native_definition_imports','native_permission_imports'])assert.deepEqual(snapshot(h)[t],before[t]);
  assert.equal(h.db.prepare('SELECT count(*) n FROM native_permission_reconciliations').get().n,1);
  assert.throws(()=>h.db.exec("UPDATE native_permission_reconciliations SET target_hash='changed'"),/immutable/);
  assert.throws(()=>h.db.exec('DELETE FROM native_permission_reconciliations'),/immutable/);
  const r=await fetch(h.root+'/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});assert.equal(r.status,423);
  for(const t of ['orders','sales_invoices','journal_entries','inventory_movements','cost_center_access'])assert.equal(h.db.prepare(`SELECT count(*) n FROM ${t}`).get().n,0);
 }finally{await h.close();}
});

test('historical reconciliation replay never restores a later revocation; a NEW preview and separate consent may restore it',async()=>{
 const h=await fixture();try{
  const p=await preview(h),command=commit(h,p),first=await h.send(command);assert.equal(first.status,200);
  h.app.get(CompanyUsersAdminService).removeRole(owner,company,staff,h.role);
  const before=snapshot(h);assert.deepEqual((await h.send(command)).body,first.body);assert.deepEqual(snapshot(h),before);
  const newer=await preview(h);assert.notEqual(newer.target_hash,p.target_hash);assert.equal((await h.send(commit(h,newer))).status,200);
 }finally{await h.close();}
});

for(const invalid of ['proof','count','target-hash','scope','challenge','source-hash','identity-change','duplicate-target','unconfirmed','empty-target','foreign-user','inactive-source','foreign-company','credential-target','foreign-role','changed-role-permissions','suspended-owner','company-inactive','lost-membership','aba-target']){
 test(`reconciliation ${invalid} rejects without side effects`,async()=>{
  const h=await fixture();try{
   const p=await preview(h),c=commit(h,p);let request=c;
   switch(invalid){
    case 'proof':p.proof='a'.repeat(64);break;
    case 'count':p.restored_scope_count=99;break;
    case 'target-hash':p.target_hash='b'.repeat(64);break;
    case 'scope':p.scopes[0].company_id=other;break;
    case 'challenge':c.challenge='c'.repeat(64);break;
    case 'source-hash':c.sourcePermissionHash='d'.repeat(64);break;
    case 'identity-change':c.identity.manifestJson=c.identity.manifestJson.replace('original-staff','different-staff');break;
    case 'duplicate-target':c.targets.push({...c.targets[0]});break;
    case 'unconfirmed':c.confirmed=false;break;
    case 'empty-target':c.targets=[];break;
    case 'foreign-user':c.targets[0].userId='absent-user';break;
    case 'inactive-source':request={...h.base,targets:[{userId:'original-suspended',companyId:company}]};break;
    case 'foreign-company':request={...h.base,targets:[{userId:staff,companyId:'company-1'}]};break;
    case 'credential-target':h.db.prepare("UPDATE users SET password_hash='changed-credential' WHERE id=?").run(staff);break;
    case 'foreign-role':h.db.prepare("INSERT INTO user_company_roles(user_id,company_id,role_id,granted_by) VALUES(?,?,'role-customer',?)").run(staff,company,owner);break;
    case 'changed-role-permissions':h.db.prepare('DELETE FROM role_permissions WHERE role_id=(SELECT id FROM roles WHERE code=?)').run(h.role);break;
    case 'suspended-owner':h.db.prepare("UPDATE users SET status='suspended' WHERE id=?").run(owner);break;
    case 'company-inactive':h.db.prepare('UPDATE companies SET is_active=0 WHERE id=?').run(company);break;
    case 'lost-membership':h.db.prepare('DELETE FROM user_company_access WHERE user_id=? AND company_id=?').run(staff,company);break;
    case 'aba-target':h.db.prepare("UPDATE companies SET name_en=name_en WHERE id=?").run(company);break;
   }
   const before=snapshot(h);assert.ok([400,409].includes((await h.send(request)).status));assert.deepEqual(snapshot(h),before);
  }finally{await h.close();}
 });
}

test('missing membership can be restored deliberately with its original private binding, never from stale preview',async()=>{
 const h=await fixture();try{
  h.db.prepare('DELETE FROM user_company_access WHERE user_id=? AND company_id=?').run(staff,company);
  const p=await preview(h);assert.equal((await h.send(commit(h,p))).status,200);assert.ok(h.db.prepare('SELECT 1 FROM user_company_access WHERE user_id=? AND company_id=?').get(staff,company));
 }finally{await h.close();}
});

test('audit failure rolls back bindings, membership and reconciliation receipt; stale proof cannot be retried as silent repair',async()=>{
 const h=await fixture();try{
  const p=await preview(h);h.db.exec("CREATE TRIGGER deny_reconcile_audit BEFORE INSERT ON audit_log WHEN NEW.action='identity.native_permission_reconciliation' BEGIN SELECT RAISE(ABORT,'probe-failure'); END;");
  const before=snapshot(h);assert.equal((await h.send(commit(h,p))).status,409);assert.deepEqual(snapshot(h),before);
  h.db.exec('DROP TRIGGER deny_reconcile_audit');const fresh=await preview(h);assert.equal((await h.send(commit(h,fresh))).status,200);
 }finally{await h.close();}
});

test('expired authentic preview cannot authorize a commit',async(t)=>{
 const h=await fixture();try{
  const now=Date.now();t.mock.timers.enable({apis:['Date'],now});const p=await preview(h);t.mock.timers.setTime(now+91_000);
  const before=snapshot(h);assert.equal((await h.send(commit(h,p))).status,409);assert.deepEqual(snapshot(h),before);
 }finally{t.mock.timers.reset();await h.close();}
});
