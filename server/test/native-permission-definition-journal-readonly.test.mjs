import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {setup,users,company} from './fixtures/native-permission-http.mjs';
import {identityCommand} from './fixtures/native-definition-http.mjs';
import {definitionJournalFixture,workspace,copy,snapshot,noBusiness} from './fixtures/native-definition-journal.mjs';
import {CompanyUsersAdminService} from '../dist/accounting/company-users-admin.service.js';
import {nativeReconcileState} from '../dist/auth/native-permission-reconcile-state.js';

// Round 78: 083 is applied by the unified sequence, so its tables are always present.
const present083=db=>{
 assert.equal(db.prepare('SELECT count(*) n FROM schema_migrations').get().n,84);
 assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name='native_definition_reconciliations'").get());
};
async function fixture(){
 const h=await setup();
 try{
  assert.equal((await h.send(h.command)).status,200);
  const role=h.db.prepare('SELECT r.code FROM user_company_roles u JOIN roles r ON r.id=u.role_id WHERE u.user_id=? AND u.company_id=?').get('original-staff',company);
  h.app.get(CompanyUsersAdminService).removeRole('definition-owner',company,'original-staff',role.code);
  h.review={protocol:'native-permission-reconcile-preview-v1',workspaceId:h.command.workspaceId,ownerId:'definition-owner',
   identity:identityCommand(users()),identityRequestHash:h.command.identityRequestHash,definitionManifestHash:h.command.definitionManifestHash,
   sourcePermissionHash:h.command.requestHash,targets:[{userId:'original-staff',companyId:company}],challenge:randomBytes(32).toString('hex')};
  return h;
 }catch(error){await h.close();throw error;}
}

test('original permission preview works read-only on the unified 83-migration schema',async()=>{
 const h=await fixture();try{
  present083(h.db);const before=snapshot(h.db),changes=h.db.prepare('SELECT total_changes() n').get().n;
  const result=await h.send(h.review);
  assert.equal(result.status,200);assert.equal(result.body.restored_scope_count,1);
  assert.equal(result.body.authority_activated,false);
  assert.deepEqual(snapshot(h.db),before);assert.equal(h.db.prepare('SELECT total_changes() n').get().n,changes);
  present083(h.db);noBusiness(h.db);
 }finally{await h.close();}
});

for(const kind of ['orphan-audit','orphan-seal','forged-receipt'])test(`permission review rejects ${kind} in the existing definition journal without writes`,async()=>{
 const h=await fixture();try{
  const zero='0'.repeat(64),scope='native-definition-reconcile-journal-v1:'+h.command.workspaceId;
  if(kind==='orphan-audit')h.db.prepare("INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,'identity.native_definition_reconciliation','workspace',?,?)")
   .run('public-orphan-audit','definition-owner',h.command.workspaceId,'{}');
  if(kind==='orphan-seal')h.db.prepare('INSERT INTO native_definition_chunks(workspace_id,transfer_id,owner_user_id,identity_request_hash,manifest_hash,chunk_index,total_chunks,chunk_hash,chunk_base64) VALUES(?,?,?,?,?,0,1,?,?)')
   .run(h.command.workspaceId,'native-definition-reconcile-receipt-'+zero,'definition-owner',h.command.identityRequestHash,zero,zero,Buffer.from('{}').toString('base64'));
  if(kind==='forged-receipt')h.db.prepare('INSERT INTO idempotency_records(scope,idempotency_key,request_hash,response_json) VALUES(?,?,?,?)')
   .run(scope,'native-definition-reconcile-'+zero,zero,'{}');
  const before=snapshot(h.db),changes=h.db.prepare('SELECT total_changes() n').get().n;
  assert.equal((await h.send(h.review)).status,409);
  assert.deepEqual(snapshot(h.db),before);assert.equal(h.db.prepare('SELECT total_changes() n').get().n,changes);
  present083(h.db);noBusiness(h.db);
 }finally{await h.close();}
});

test('a valid committed definition journal blocks original-binding review before caller identity parsing',()=>{
 const h=definitionJournalFixture();try{
  const next=copy(h.manifest);next.companies[0].nameEn='Explicit metadata review';
  assert.equal(h.run(h.preview(next)).definitions_reconciled,true);
  const before=snapshot(h.db);
  assert.throws(()=>nativeReconcileState(h.db,{workspaceId:workspace,identity:null}),
   error=>error.message==='native_permission_reconciliation_requires_review');
  assert.deepEqual(snapshot(h.db),before);present083(h.db);noBusiness(h.db);
 }finally{h.close();}
});
