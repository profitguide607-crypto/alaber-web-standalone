import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {identityCommand} from './fixtures/native-definition-http.mjs';
import {setup,users} from './fixtures/native-permission-http.mjs';
import {AccountingService} from '../dist/accounting/accounting.service.js';

// DOCUMENTATION PROBE, not a fix. R76 must establish whether the only
// reactivation mechanism available on this source restores the membership that
// SCOPE-DECISION-SMART-ID-P3 denies to a suspended import. Reactivate is NOT
// modified here; the assertions pin today's behaviour so the gap cannot be
// forgotten. A red run after a future change is the signal to re-decide scope.
const rows=(h,id)=>({access:h.db.prepare('SELECT count(*) n FROM user_company_access WHERE user_id=?').get(id).n,
 roles:h.db.prepare('SELECT count(*) n FROM user_company_roles WHERE user_id=?').get(id).n,
 status:h.db.prepare('SELECT status FROM users WHERE id=?').get(id).status});

const reactivate=(h,id)=>{
 const source=structuredClone(users());source.find(u=>u.id===id).isActive=true;
 const identity=identityCommand(source);
 const base={protocol:'native-identity-reconcile-preview-v1',workspaceId:h.command.workspaceId,ownerId:'definition-owner',
  identity,identityRequestHash:identity.requestHash,targets:[id],challenge:randomBytes(32).toString('hex')};
 return {base,commit:preview=>({...base,protocol:'native-identity-reconcile-commit-v1',preview,confirmed:true})};
};

test('probe: the only reactivation path flips account status and restores NO company membership',async()=>{
 const h=await setup();try{
  assert.equal((await h.send(h.command)).status,200);
  assert.deepEqual(rows(h,'original-suspended'),{access:0,roles:0,status:'suspended'});
  const {base,commit}=reactivate(h,'original-suspended');
  const preview=await h.send(base);assert.equal(preview.status,200);
  assert.equal(preview.body.grants_permissions,false);assert.equal(preview.body.authority_activated,false);
  const done=await h.send(commit(preview.body));assert.equal(done.status,200);
  assert.equal(rows(h,'original-suspended').status,'active');
  assert.deepEqual(rows(h,'original-suspended'),{access:0,roles:0,status:'active'});
  assert.equal(h.db.prepare('SELECT count(*) n FROM user_company_access').get().n,4);
  assert.equal(h.db.prepare('SELECT count(*) n FROM native_permission_imports').get().n,1);
 }finally{await h.close();}
});

test('probe: a reactivated member gains no authority until an operator grants access explicitly',async()=>{
 const h=await setup();try{
  assert.equal((await h.send(h.command)).status,200);
  const {base,commit}=reactivate(h,'original-suspended');
  const preview=await h.send(base);assert.equal((await h.send(commit(preview.body))).status,200);
  // Reactivation clears the account-level block, so a company permission check
  // still fails and the member is absent from the company member list: the
  // account is active while carrying zero company authority of any kind.
  const accounting=h.app.get(AccountingService);
  assert.throws(()=>accounting.assertCompanyPermission('original-suspended',h.command.workspaceId===''?'x':'local-definition-company','catalog:read'),e=>e.getStatus?.()===403);
  assert.equal(accounting.companyUsers('definition-owner','local-definition-company').some(u=>u.id==='original-suspended'),false);
  assert.deepEqual(rows(h,'original-suspended'),{access:0,roles:0,status:'active'});
  for(const t of ['orders','sales_invoices','journal_entries','inventory_movements'])assert.equal(h.db.prepare(`SELECT count(*) n FROM ${t}`).get().n,0);
 }finally{await h.close();}
});
