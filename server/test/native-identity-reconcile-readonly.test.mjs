import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {harness,identityCommand,digest,credential} from './fixtures/native-definition-http.mjs';
import {users,setup,company,other,scope} from './fixtures/native-permission-http.mjs';
import {AuthService} from '../dist/auth/auth.service.js';
const owner='definition-owner',staff='original-staff',password='public-interop-vector-only-π';
async function fixture(){const source=users(),h=await harness({users:source});return {...h,source};}
function command(h,edit=u=>{u.loginIdentifier='updated-staff';u.contactEmail='updated@example.invalid';u.displayName='Updated staff';}){
 const source=structuredClone(h.source),u=source.find(u=>u.id===staff);edit(u,source);
 const identity=identityCommand(source);
 return {protocol:'native-identity-reconcile-preview-v1',workspaceId:JSON.parse(identity.manifestJson).workspaceId,ownerId:owner,identity,identityRequestHash:identity.requestHash,targets:[staff],challenge:randomBytes(32).toString('hex')};
}
const commit=(c,p)=>({...c,protocol:'native-identity-reconcile-commit-v1',preview:p,confirmed:true});
const snapshot=h=>Object.fromEntries(['users','account_contacts','refresh_sessions','roles','role_permissions','user_company_access','user_company_roles','native_identity_imports','native_definition_imports','native_permission_imports','native_permission_reconciliations','native_identity_reconciliations','audit_log'].map(t=>[t,h.db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]));

test('sealed identity preview is read-only; selected canonical login/contact change preserves IDs, grants and immutable imports',async()=>{
 const h=await fixture();try{
  const c=command(h),before=snapshot(h),p=await h.send(c);assert.equal(p.status,200);assert.deepEqual(snapshot(h),before);
  assert.equal(p.body.changed_user_count,1);assert.deepEqual(p.body.users[0].fields.map(f=>f.field),['loginIdentifier','contactEmail','displayName']);
  assert.equal(p.body.users[0].credential_changed,false);assert.equal(p.body.phone_ownership_verified,false);
  const r=await h.send(commit(c,p.body));assert.equal(r.status,200);assert.equal(r.body.identities_reconciled,true);assert.equal(r.body.grants_permissions,false);assert.equal(r.body.authority_activated,false);
  assert.equal(h.db.prepare('SELECT email FROM users WHERE id=?').get(staff).email,'updated-staff');
  const after=snapshot(h);for(const t of ['roles','role_permissions','user_company_access','user_company_roles','native_identity_imports','native_definition_imports','native_permission_imports'])assert.deepEqual(after[t],before[t]);
  assert.deepEqual(after.users.filter(u=>u.id!==staff),before.users.filter(u=>u.id!==staff));
  for(const t of ['orders','sales_invoices','journal_entries'])assert.equal(h.db.prepare(`SELECT count(*) n FROM ${t}`).get().n,0);
  assert.deepEqual(h.db.prepare('PRAGMA foreign_key_check').all(),[]);
  assert.equal((await fetch(h.root+'/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,423);
 }finally{await h.close();}
});

test('login change revokes actual access and refresh families; historical replay cannot revoke newly issued sessions or roll back later identity changes',async()=>{
 const h=await fixture();try{
  const auth=h.app.get(AuthService),old=await auth.login(staff,password),untouched=await auth.login(owner,password);
  const c=command(h),p=await h.send(c);assert.equal(p.status,200);assert.equal(p.body.users[0].sessions_to_revoke,1);
  const r=await h.send(commit(c,p.body));assert.equal(r.status,200);
  assert.throws(()=>auth.verifyAccess(old.accessToken));await assert.rejects(auth.refresh(old.refreshToken));assert.equal(auth.verifyAccess(untouched.accessToken).sub,owner);
  await assert.rejects(auth.login(staff,password));const fresh=await auth.login('updated-staff',password);assert.equal(auth.verifyAccess(fresh.accessToken).sub,staff);
  const before=snapshot(h);assert.deepEqual((await h.send(commit(c,p.body))).body,r.body);assert.deepEqual(snapshot(h),before);assert.equal(auth.verifyAccess(fresh.accessToken).sub,staff);
  const next=command(h,u=>u.loginIdentifier='next-staff'),n=await h.send(next);assert.equal(n.status,200);assert.equal((await h.send(commit(next,n.body))).status,200);
  const changed=snapshot(h);await h.send(commit(c,p.body));assert.deepEqual(snapshot(h),changed);assert.equal(h.db.prepare('SELECT email FROM users WHERE id=?').get(staff).email,'next-staff');
 }finally{await h.close();}
});

test('credential delta is boolean only in preview, immutable receipt and audit; atomic update revokes sessions without exposing verifier',async()=>{
 const h=await fixture();try{
  const auth=h.app.get(AuthService),old=await auth.login(staff,password);
  const c=command(h,u=>u.credential=u.credential.replace('HCj0','ACj0')),p=await h.send(c);assert.equal(p.status,200);assert.equal(p.body.users[0].credential_changed,true);
  const r=await h.send(commit(c,p.body));assert.equal(r.status,200);assert.throws(()=>auth.verifyAccess(old.accessToken));await assert.rejects(auth.login(staff,password));
  const exposed=JSON.stringify({p:p.body,r:r.body,receipts:h.db.prepare('SELECT * FROM native_identity_reconciliations').all(),audit:h.db.prepare("SELECT metadata_json FROM audit_log WHERE action='identity.native_identity_reconciliation'").all()});
  for(const text of [credential,'HCj0jJn1W6TgoPU','ACj0jJn1W6TgoPU','local-argon2id-v1$',password])assert.ok(!exposed.includes(text));
 }finally{await h.close();}
});

test('contact-only change does not revoke sessions or grant phone ownership',async()=>{
 const h=await fixture();try{
  const auth=h.app.get(AuthService),tokens=await auth.login(staff,password),c=command(h,u=>u.contactPhone='+962791112222'),p=await h.send(c);
  assert.equal(p.status,200);assert.equal(p.body.users[0].sessions_to_revoke,0);const r=await h.send(commit(c,p.body));assert.equal(r.status,200);assert.equal(auth.verifyAccess(tokens.accessToken).sub,staff);assert.equal(r.body.phone_ownership_verified,false);
 }finally{await h.close();}
});

for(const invalid of ['foreign-workspace','wrong-owner','new-user-id','owner-promotion','unselected-unknown-id','duplicate-target','unsorted-target','empty-target','unknown-field','missing-confirmation','proof','edited-delta','stale-target','new-session','expired-proof','no-change','alias-collision','numeric-phone-collision']){
 test(`identity reconciliation ${invalid} rejects without mutation`,async()=>{
  const h=await fixture();try{
   let c=command(h),body=c;
   if(invalid==='foreign-workspace')c.workspaceId='a'.repeat(64);
   if(invalid==='wrong-owner')c.ownerId=staff;
   if(invalid==='unselected-unknown-id')c.targets=['unknown-user'];
   if(invalid==='duplicate-target')c.targets=[staff,staff];
   if(invalid==='unsorted-target')c.targets=[staff,owner];
   if(invalid==='empty-target')c.targets=[];
   if(invalid==='unknown-field')c.skipCollision=true;
   if(invalid==='alias-collision')c=command(h,u=>u.loginIdentifier=owner);
   if(invalid==='numeric-phone-collision'){
    h.db.prepare('UPDATE users SET phone=? WHERE id=?').run('+962791112222',owner);
    c=command(h,u=>u.loginIdentifier='+962791112222');
   }
   if(invalid==='owner-promotion')c=command(h,u=>u.isWorkspaceOwner=true);
   if(invalid==='new-user-id')c=command(h,u=>u.id='unimported-staff');
   if(invalid==='no-change')c=command(h,()=>{});
   body=c;
   if(['missing-confirmation','proof','edited-delta','stale-target','new-session','expired-proof','no-change'].includes(invalid)){
    const p=await h.send(c);assert.equal(p.status,200);body=commit(c,p.body);
    if(invalid==='missing-confirmation')body.confirmed=false;
    if(invalid==='proof')body.preview.proof='a'.repeat(64);
    if(invalid==='edited-delta')body.preview.users[0].fields=[];
    if(invalid==='stale-target')h.db.prepare('UPDATE users SET display_name=display_name WHERE id=?').run(staff);
    if(invalid==='new-session')await h.app.get(AuthService).login(staff,password);
    if(invalid==='expired-proof')body.preview.expires_at=Date.now()-1;
   }
   const before=snapshot(h),r=await h.send(body);assert.notEqual(r.status,200,invalid);assert.deepEqual(snapshot(h),before);
  }finally{await h.close();}
 });
}

test('audit failure rolls back credentials, contacts, session revocation and reconciliation receipt',async()=>{
 const h=await fixture();try{
  const auth=h.app.get(AuthService),session=await auth.login(staff,password),c=command(h,u=>{u.loginIdentifier='reviewed-staff';u.credential=u.credential.replace('HCj0','ACj0');u.contactPhone='+962791112222';}),p=await h.send(c);assert.equal(p.status,200);
  h.db.exec("CREATE TRIGGER fail_identity_audit BEFORE INSERT ON audit_log WHEN NEW.action='identity.native_identity_reconciliation' BEGIN SELECT RAISE(ABORT,'test-metadata-audit-failure'); END;");
  // The trigger does not change DB data versions; if rejected at CAS it must
  // still be read-only. Fresh preview ensures the audited write is exercised.
  const fresh=await h.send(c),before=snapshot(h);assert.equal(fresh.status,200);assert.equal((await h.send(commit(c,fresh.body))).status,409);assert.deepEqual(snapshot(h),before);assert.equal(auth.verifyAccess(session.accessToken).sub,staff);
  h.db.exec('DROP TRIGGER fail_identity_audit');const next=await h.send(c);assert.equal((await h.send(commit(c,next.body))).status,200);
 }finally{await h.close();}
});

test('last effective active company manager cannot be suspended by identity reconciliation',async()=>{
 const source=users();source[0].scopes=[scope(company,['companies:manage','users:manage'])];
 const h=await setup({source});h.source=source;
 try{
  assert.equal((await h.send(h.command)).status,200);
  h.db.prepare('DELETE FROM user_company_roles WHERE user_id=? AND company_id=?').run(owner,company);
  const c=command(h,u=>u.isActive=false),p=await h.send(c);assert.equal(p.status,200);const before=snapshot(h);assert.equal((await h.send(commit(c,p.body))).status,409);assert.deepEqual(snapshot(h),before);
 }finally{await h.close();}
});

test('suspension and reactivation never resurrect old access or refresh sessions',async()=>{
 const h=await fixture();try{
  const auth=h.app.get(AuthService),tokens=await auth.login(staff,password);
  for(const active of [false,true]){
   const c=command(h,u=>u.isActive=active),p=await h.send(c);assert.equal(p.status,200);
   assert.equal((await h.send(commit(c,p.body))).status,200);
   assert.throws(()=>auth.verifyAccess(tokens.accessToken));await assert.rejects(auth.refresh(tokens.refreshToken));
  }
  assert.equal(auth.verifyAccess((await auth.login(staff,password)).accessToken).sub,staff);
 }finally{await h.close();}
});

test('immutable identity reconciliation receipts cannot be changed or deleted',async()=>{
 const h=await fixture();try{
  const c=command(h),p=await h.send(c);assert.equal((await h.send(commit(c,p.body))).status,200);
  assert.throws(()=>h.db.exec("UPDATE native_identity_reconciliations SET command_hash='tampered'"),/immutable/);
  assert.throws(()=>h.db.exec('DELETE FROM native_identity_reconciliations'),/immutable/);
 }finally{await h.close();}
});
